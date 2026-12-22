"""Bounded recovery helpers for the durable comment journal.

Additive state only: issue_leases and event_attempts tables; assignments CHECK
constraint is widened to allow quarantine. Legacy tables and inserts are kept.
"""
from datetime import datetime, timedelta, timezone
from uuid import uuid4

DEFAULT_LEASE_SEC = 300
DEFAULT_MAX_ATTEMPTS = 3


def now():
    return datetime.now(timezone.utc)


def parse(value):
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def lease_seconds(value):
    if value is None:
        return DEFAULT_LEASE_SEC
    try:
        seconds = int(value)
    except (TypeError, ValueError):
        raise ValueError('leaseSec must be a positive integer')
    if seconds <= 0:
        raise ValueError('leaseSec must be a positive integer')
    return seconds


def max_attempts(value):
    if value is None:
        return DEFAULT_MAX_ATTEMPTS
    try:
        limit = int(value)
    except (TypeError, ValueError):
        raise ValueError('maxAttempts must be a positive integer')
    if limit <= 0:
        raise ValueError('maxAttempts must be a positive integer')
    return limit


def deadline(lease):
    return (now() + timedelta(seconds=lease)).isoformat(timespec='microseconds')


def ensure_tables(db):
    db.execute('CREATE TABLE IF NOT EXISTS issue_leases (company TEXT NOT NULL, agent TEXT NOT NULL, issue TEXT NOT NULL, token TEXT NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY(company, agent, issue))')
    db.execute('CREATE TABLE IF NOT EXISTS event_attempts (company TEXT NOT NULL, agent TEXT NOT NULL, issue TEXT NOT NULL, kind TEXT NOT NULL, event TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(company, agent, issue, kind, event))')
    row = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='assignments'").fetchone()
    sql = row[0] if row and row[0] else ''
    if 'quarantined' not in sql:
        db.execute('ALTER TABLE assignments RENAME TO assignments_recovery_old')
        db.execute("CREATE TABLE assignments (company TEXT NOT NULL, agent TEXT NOT NULL, issue TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','claimed','quarantined')), token TEXT, PRIMARY KEY(company, agent, issue))")
        db.execute('INSERT INTO assignments (company, agent, issue, state, token) SELECT company, agent, issue, state, token FROM assignments_recovery_old')
        db.execute('DROP TABLE assignments_recovery_old')


def acquire(journal, prefix, lease_sec=None):
    lease = lease_seconds(lease_sec)
    company, agent, issue = prefix
    db = journal.db
    db.execute('BEGIN IMMEDIATE')
    try:
        ensure_tables(db)
        lock = db.execute('SELECT token FROM issue_locks WHERE company=? AND agent=? AND issue=?', (company, agent, issue)).fetchone()
        lease_row = db.execute('SELECT token, expires_at FROM issue_leases WHERE company=? AND agent=? AND issue=?', (company, agent, issue)).fetchone()
        claimed = db.execute("SELECT (SELECT COUNT(*) FROM comments WHERE company=? AND agent=? AND issue=? AND state='claimed') + (SELECT COUNT(*) FROM assignments WHERE company=? AND agent=? AND issue=? AND state='claimed')", (company, agent, issue, company, agent, issue)).fetchone()[0]
        token = None
        takeover = False
        if lock is None and claimed == 0:
            token = uuid4().hex
            db.execute('INSERT INTO issue_locks (company, agent, issue, token) VALUES (?, ?, ?, ?)', (company, agent, issue, token))
        elif lock is not None:
            expires = parse(lease_row[1]) if lease_row and lease_row[0] == lock[0] else None
            expired = expires is not None and expires <= now()
            if claimed == 0 and expired:
                token = uuid4().hex
                takeover = True
                db.execute('DELETE FROM issue_locks WHERE company=? AND agent=? AND issue=?', (company, agent, issue))
                db.execute('INSERT INTO issue_locks (company, agent, issue, token) VALUES (?, ?, ?, ?)', (company, agent, issue, token))
        if token:
            db.execute('INSERT INTO issue_leases (company, agent, issue, token, expires_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(company, agent, issue) DO UPDATE SET token=excluded.token, expires_at=excluded.expires_at', (company, agent, issue, token, deadline(lease)))
        db.execute('COMMIT')
    except BaseException:
        db.execute('ROLLBACK')
        raise
    return {'token': token, 'takeover': takeover, 'claimed': claimed}


def renew(journal, prefix, token, lease_sec=None):
    lease = lease_seconds(lease_sec)
    company, agent, issue = prefix
    db = journal.db
    db.execute('BEGIN IMMEDIATE')
    try:
        ensure_tables(db)
        lock = db.execute('SELECT token FROM issue_locks WHERE company=? AND agent=? AND issue=?', (company, agent, issue)).fetchone()
        lease_row = db.execute('SELECT token, expires_at FROM issue_leases WHERE company=? AND agent=? AND issue=?', (company, agent, issue)).fetchone()
        expires = parse(lease_row[1]) if lease_row and lease_row[0] == token else None
        if lock is None or lock[0] != token or expires is None or expires <= now():
            db.execute('COMMIT')
            return False
        db.execute('INSERT INTO issue_leases (company, agent, issue, token, expires_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(company, agent, issue) DO UPDATE SET token=excluded.token, expires_at=excluded.expires_at', (company, agent, issue, token, deadline(lease)))
        db.execute('COMMIT')
    except BaseException:
        db.execute('ROLLBACK')
        raise
    return True


def accept(journal, prefix, items, lease_sec=None):
    return journal.accept(prefix, items, lease_seconds(lease_sec))


def bump_attempt(db, prefix, kind, event):
    company, agent, issue = prefix
    row = db.execute('SELECT attempts FROM event_attempts WHERE company=? AND agent=? AND issue=? AND kind=? AND event=?', (company, agent, issue, kind, event)).fetchone()
    attempts = (row[0] if row else 0) + 1
    db.execute('INSERT INTO event_attempts (company, agent, issue, kind, event, attempts) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(company, agent, issue, kind, event) DO UPDATE SET attempts=excluded.attempts', (company, agent, issue, kind, event, attempts))
    return attempts


def release_comment(journal, key, token, limit=None):
    limit = max_attempts(limit)
    company, agent, issue, comment = key
    prefix = (company, agent, issue)
    db = journal.db
    db.execute('BEGIN IMMEDIATE')
    try:
        ensure_tables(db)
        row = db.execute("SELECT 1 FROM comments WHERE company=? AND agent=? AND issue=? AND comment=? AND state='claimed' AND token=?", (company, agent, issue, comment, token)).fetchone()
        if row is None:
            db.execute('COMMIT')
            return False
        attempts = bump_attempt(db, prefix, 'comment', comment)
        if attempts >= limit:
            cur = db.execute("UPDATE comments SET state='quarantined', token=NULL, reason='max_attempts' WHERE company=? AND agent=? AND issue=? AND comment=? AND state='claimed' AND token=?", (company, agent, issue, comment, token))
        else:
            cur = db.execute("UPDATE comments SET state='pending', token=NULL WHERE company=? AND agent=? AND issue=? AND comment=? AND state='claimed' AND token=?", (company, agent, issue, comment, token))
        changed = cur.rowcount == 1
        db.execute('COMMIT')
    except BaseException:
        db.execute('ROLLBACK')
        raise
    return changed


def release_assignment(journal, prefix, token, limit=None):
    limit = max_attempts(limit)
    company, agent, issue = prefix
    db = journal.db
    db.execute('BEGIN IMMEDIATE')
    try:
        ensure_tables(db)
        row = db.execute("SELECT 1 FROM assignments WHERE company=? AND agent=? AND issue=? AND state='claimed' AND token=?", (company, agent, issue, token)).fetchone()
        if row is None:
            db.execute('COMMIT')
            return False
        attempts = bump_attempt(db, prefix, 'assignment', '')
        if attempts >= limit:
            cur = db.execute("UPDATE assignments SET state='quarantined', token=NULL WHERE company=? AND agent=? AND issue=? AND state='claimed' AND token=?", (company, agent, issue, token))
        else:
            cur = db.execute("UPDATE assignments SET state='pending', token=NULL WHERE company=? AND agent=? AND issue=? AND state='claimed' AND token=?", (company, agent, issue, token))
        changed = cur.rowcount == 1
        db.execute('COMMIT')
    except BaseException:
        db.execute('ROLLBACK')
        raise
    return changed
