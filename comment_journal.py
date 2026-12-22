"""SQLite journal for the opt-in durable comment queue.

One shared database on a local filesystem coordinates all adapter workers of one
Paperclip installation. Each issue has at most one processing lock. A claimed
event is never retried automatically: a claim can also mean the request reached
the peer while the local process died before confirming it. Pending verified
events are drained by whichever worker holds the issue lock.
"""
from datetime import datetime, timezone
import os
import json
from pathlib import Path
import sqlite3
import uuid


def _instant(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError('timestamp must be an ISO 8601 string with timezone')
    try:
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError as exc:
        raise ValueError('invalid timestamp') from exc
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValueError('timestamp requires timezone')
    return parsed.astimezone(timezone.utc)


def _key(key):
    if not isinstance(key, (tuple, list)) or len(key) != 4:
        raise ValueError('key must contain company, agent, issue, comment')
    if any(not isinstance(item, str) or not item.strip() or item != item.strip() for item in key):
        raise ValueError('key components must be nonempty trimmed strings')
    return tuple(key)


def _prefix(prefix):
    if not isinstance(prefix, (tuple, list)) or len(prefix) != 3:
        raise ValueError('prefix must contain company, agent, issue')
    if any(not isinstance(item, str) or not item.strip() or item != item.strip() for item in prefix):
        raise ValueError('prefix components must be nonempty trimmed strings')
    return tuple(prefix)


class CommentJournal:
    def __init__(self, path, cutover, *, initialize=False):
        if not isinstance(path, str) or not os.path.isabs(path) or not os.path.basename(path):
            raise ValueError('journal path must be absolute')
        self.cutover = _instant(cutover)
        self.cutover_text = self.cutover.isoformat(timespec='microseconds')
        if initialize:
            if self.cutover <= datetime.now(timezone.utc):
                raise ValueError('initial cutover must be in the future')
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
        elif not os.path.isfile(path):
            raise ValueError('journal missing: initialize explicitly before cutover; never recreate after cutover')
        self.db = sqlite3.connect(Path(path).as_uri() + '?mode=rw', uri=True, timeout=30, isolation_level=None)
        try:
            self.db.execute('PRAGMA busy_timeout=30000')
            self.db.execute('BEGIN IMMEDIATE')
            if not initialize and not self.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='metadata'").fetchone():
                raise ValueError('uninitialized journal')
            self.db.execute('CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
            self.db.execute("CREATE TABLE IF NOT EXISTS comments (company TEXT NOT NULL, agent TEXT NOT NULL, issue TEXT NOT NULL, comment TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','claimed','completed','quarantined')), token TEXT, reason TEXT, created_at TEXT, body TEXT, author TEXT, PRIMARY KEY(company,agent,issue,comment))")
            self.db.execute("CREATE TABLE IF NOT EXISTS assignments (company TEXT NOT NULL, agent TEXT NOT NULL, issue TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','claimed')), token TEXT, PRIMARY KEY(company,agent,issue))")
            self.db.execute('CREATE TABLE IF NOT EXISTS issue_locks (company TEXT NOT NULL, agent TEXT NOT NULL, issue TEXT NOT NULL, token TEXT NOT NULL, PRIMARY KEY(company,agent,issue))')
            self.db.execute('CREATE TABLE IF NOT EXISTS issue_sessions (company TEXT NOT NULL, agent TEXT NOT NULL, issue TEXT NOT NULL, session TEXT NOT NULL, PRIMARY KEY(company,agent,issue))')
            existing = self.db.execute("SELECT value FROM metadata WHERE key='cutover'").fetchone()
            if existing is None and initialize:
                self.db.execute("INSERT INTO metadata VALUES ('cutover', ?)", (self.cutover_text,))
            elif existing is None:
                raise ValueError('uninitialized journal')
            elif existing[0] != self.cutover_text:
                raise ValueError('journal cutover differs from existing cutover')
            self.db.execute('COMMIT')
        except BaseException:
            if self.db.in_transaction:
                self.db.execute('ROLLBACK')
            self.db.close()
            raise

    def close(self):
        self.db.close()

    # -- registration and verification -----------------------------------

    def register(self, prefix, ids):
        """Record explicit comment IDs as awaiting verification before any read."""
        prefix = _prefix(prefix)
        self.db.execute('BEGIN IMMEDIATE')
        try:
            for event_id in ids:
                key = _key([*prefix, event_id])
                self.db.execute("INSERT OR IGNORE INTO comments (company,agent,issue,comment,state,reason) VALUES (?,?,?,?,'pending','awaiting_verification')", key)
            self.db.execute('COMMIT')
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def awaiting_verification(self, prefix):
        """Return registered IDs that a later wake must reverify."""
        return [r[0] for r in self.db.execute("SELECT comment FROM comments WHERE company=? AND agent=? AND issue=? AND state='pending' AND reason='awaiting_verification' ORDER BY comment", _prefix(prefix))]

    def request_assignment(self, prefix):
        """Record that an assignment wake asks for work on this issue."""
        prefix = _prefix(prefix)
        self.db.execute("INSERT OR IGNORE INTO assignments VALUES (?,?,?,'pending',NULL)", prefix)

    def accept(self, prefix, items, lease_sec=None):
        """Apply verification to registered IDs and try to acquire the issue lock.

        items: [{'id': str, 'verified': bool, 'createdAt': str|null}, ...]
        Returns {'token': str|None, 'pending': int, 'claimed': int}. A token is
        present only for the single worker that now holds the issue lock.
        """
        prefix = _prefix(prefix)
        token = uuid.uuid4().hex
        self.db.execute('BEGIN IMMEDIATE')
        try:
            for item in items:
                event_id = item.get('id')
                verified = item.get('verified') is True
                created = None
                reason = None
                if not verified:
                    reason = 'unverified'
                else:
                    try:
                        instant = _instant(item.get('createdAt'))
                        if instant < self.cutover:
                            reason = 'before_cutover'
                        else:
                            created = instant.isoformat(timespec='microseconds')
                    except ValueError:
                        reason = 'missing_or_invalid_time'
                key = _key([*prefix, event_id])
                body = item.get('body') if isinstance(item.get('body'), str) else None
                author = item.get('author') if isinstance(item.get('author'), str) else None
                if reason:
                    self.db.execute("UPDATE comments SET state='quarantined',reason=?,created_at=? WHERE company=? AND agent=? AND issue=? AND comment=? AND state='pending' AND reason='awaiting_verification'", (reason, created, *key))
                else:
                    self.db.execute("UPDATE comments SET reason=NULL,created_at=?,body=?,author=? WHERE company=? AND agent=? AND issue=? AND comment=? AND state='pending' AND reason='awaiting_verification'", (created, body, author, *key))
            # Lock and lease share this transaction; missing leases are never
            # evidence that a potentially running legacy holder is dead.
            from comment_journal_recovery import ensure_tables, deadline, lease_seconds
            ensure_tables(self.db)
            outstanding = self.db.execute("SELECT (SELECT COUNT(*) FROM comments WHERE company=? AND agent=? AND issue=? AND state='claimed') + (SELECT COUNT(*) FROM assignments WHERE company=? AND agent=? AND issue=? AND state='claimed')", (*prefix, *prefix)).fetchone()[0]
            cur = self.db.execute('INSERT OR IGNORE INTO issue_locks SELECT ?,?,?,? WHERE ?=0', (*prefix, token, outstanding))
            acquired = bool(cur.rowcount)
            if acquired:
                self.db.execute('INSERT INTO issue_leases VALUES (?,?,?,?,?) ON CONFLICT(company,agent,issue) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at', (*prefix, token, deadline(lease_seconds(lease_sec))))
            pending = self.db.execute("SELECT COUNT(*) FROM comments WHERE company=? AND agent=? AND issue=? AND state='pending' AND reason IS NULL", prefix).fetchone()[0]
            claimed = self.db.execute("SELECT COUNT(*) FROM comments WHERE company=? AND agent=? AND issue=? AND state='claimed'", prefix).fetchone()[0]
            claimed += self.db.execute("SELECT COUNT(*) FROM assignments WHERE company=? AND agent=? AND issue=? AND state='claimed'", prefix).fetchone()[0]
            quarantined = []
            for item in items:
                row = self.db.execute('SELECT state,reason FROM comments WHERE company=? AND agent=? AND issue=? AND comment=?', (*prefix, item['id'])).fetchone()
                if row and row[0] == 'quarantined':
                    quarantined.append([item['id'], row[0], row[1]])
            self.db.execute('COMMIT')
            return {'token': token if acquired else None, 'pending': pending, 'claimed': claimed, 'quarantined': quarantined}
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def _require_lock(self, prefix, token):
        lock = self.db.execute('SELECT token FROM issue_locks WHERE company=? AND agent=? AND issue=?', prefix).fetchone()
        if not lock or lock[0] != token:
            raise ValueError('issue lock not held')
        from comment_journal_recovery import now, parse
        lease = self.db.execute('SELECT token, expires_at FROM issue_leases WHERE company=? AND agent=? AND issue=?', prefix).fetchone()
        expiry = parse(lease[1]) if lease and lease[0] == token else None
        if expiry is None or expiry <= now():
            raise ValueError('issue lease missing or expired')

    def claim_next(self, prefix, token, exclude_ids=(), exclude_assignment=False):
        """Claim the next pending assignment or earliest verified comment."""
        prefix = _prefix(prefix)
        self.db.execute('BEGIN IMMEDIATE')
        try:
            self._require_lock(prefix, token)
            if not exclude_assignment:
                row = self.db.execute("SELECT 1 FROM assignments WHERE company=? AND agent=? AND issue=? AND state='pending'", prefix).fetchone()
                if row:
                    claim = uuid.uuid4().hex
                    self.db.execute("UPDATE assignments SET state='claimed',token=? WHERE company=? AND agent=? AND issue=?", (claim, *prefix))
                    self.db.execute('COMMIT')
                    return {'kind': 'assignment', 'token': claim}
            sql = "SELECT comment,body,author FROM comments WHERE company=? AND agent=? AND issue=? AND state='pending' AND reason IS NULL"
            params = list(prefix)
            if exclude_ids:
                sql += " AND comment NOT IN (" + ",".join(['?'] * len(exclude_ids)) + ")"
                params.extend(exclude_ids)
            sql += " ORDER BY (created_at IS NULL), created_at, comment LIMIT 1"
            row = self.db.execute(sql, params).fetchone()
            if not row:
                self.db.execute('COMMIT')
                return None
            claim = uuid.uuid4().hex
            self.db.execute("UPDATE comments SET state='claimed',token=?,reason=NULL WHERE company=? AND agent=? AND issue=? AND comment=? AND state='pending'", (claim, *prefix, row[0]))
            self.db.execute('COMMIT')
            return {'kind': 'comment', 'id': row[0], 'body': row[1], 'author': row[2], 'token': claim}
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    # -- completion, release and lock management -------------------------

    def _checkpoint(self, prefix, session):
        if session is not None:
            encoded = json.dumps(session, separators=(',', ':'), allow_nan=False)
            self.db.execute('INSERT INTO issue_sessions VALUES (?,?,?,?) ON CONFLICT(company,agent,issue) DO UPDATE SET session=excluded.session', (*prefix, encoded))

    def load_session(self, prefix, token):
        prefix = _prefix(prefix)
        self._require_lock(prefix, token)
        row = self.db.execute('SELECT session FROM issue_sessions WHERE company=? AND agent=? AND issue=?', prefix).fetchone()
        return json.loads(row[0]) if row else None

    def operator_clear_session(self, prefix):
        """Clear a checkpoint only while no worker holds this issue's lock."""
        prefix = _prefix(prefix)
        self.db.execute('BEGIN IMMEDIATE')
        try:
            if self.db.execute('SELECT 1 FROM issue_locks WHERE company=? AND agent=? AND issue=?', prefix).fetchone():
                raise ValueError('issue lock is held; quiesce and reconcile before clearing session')
            cur = self.db.execute('DELETE FROM issue_sessions WHERE company=? AND agent=? AND issue=?', prefix)
            self.db.execute('COMMIT')
            return cur.rowcount == 1
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def complete_comment(self, key, token, session=None):
        key = _key(key)
        if not isinstance(token, str) or not token:
            raise ValueError('claim token required')
        self.db.execute('BEGIN IMMEDIATE')
        try:
            cur = self.db.execute("UPDATE comments SET state='completed', token=NULL WHERE company=? AND agent=? AND issue=? AND comment=? AND state='claimed' AND token=?", (*key, token))
            if cur.rowcount == 1:
                self._checkpoint(key[:3], session)
            self.db.execute('COMMIT')
            return cur.rowcount == 1
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def release_comment(self, key, token):
        key = _key(key)
        if not isinstance(token, str) or not token:
            raise ValueError('claim token required')
        cur = self.db.execute("UPDATE comments SET state='pending', token=NULL WHERE company=? AND agent=? AND issue=? AND comment=? AND state='claimed' AND token=?", (*key, token))
        return cur.rowcount == 1

    def complete_assignment(self, prefix, token, session=None):
        prefix = _prefix(prefix)
        self.db.execute('BEGIN IMMEDIATE')
        try:
            cur = self.db.execute("DELETE FROM assignments WHERE company=? AND agent=? AND issue=? AND state='claimed' AND token=?", (*prefix, token))
            if cur.rowcount == 1:
                self._checkpoint(prefix, session)
            self.db.execute('COMMIT')
            return cur.rowcount == 1
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def release_assignment(self, prefix, token):
        prefix = _prefix(prefix)
        cur = self.db.execute("UPDATE assignments SET state='pending', token=NULL WHERE company=? AND agent=? AND issue=? AND state='claimed' AND token=?", (*prefix, token))
        return cur.rowcount == 1

    def end(self, prefix, token):
        prefix = _prefix(prefix)
        self.db.execute('BEGIN IMMEDIATE')
        try:
            self._require_lock(prefix, token)
            pending = self.db.execute("SELECT COUNT(*) FROM comments WHERE company=? AND agent=? AND issue=? AND state='pending' AND reason IS NULL", prefix).fetchone()[0]
            pending += self.db.execute("SELECT COUNT(*) FROM assignments WHERE company=? AND agent=? AND issue=? AND state='pending'", prefix).fetchone()[0]
            claimed = self.db.execute("SELECT COUNT(*) FROM comments WHERE company=? AND agent=? AND issue=? AND state='claimed'", prefix).fetchone()[0]
            claimed += self.db.execute("SELECT COUNT(*) FROM assignments WHERE company=? AND agent=? AND issue=? AND state='claimed'", prefix).fetchone()[0]
            released = False
            if pending == 0 and claimed == 0:
                self.db.execute('DELETE FROM issue_locks WHERE company=? AND agent=? AND issue=? AND token=?', (*prefix, token))
                released = True
            self.db.execute('COMMIT')
            return {'released': released, 'pending': pending, 'claimed': claimed}
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def abandon(self, prefix, token, exclude_ids=(), exclude_assignment=False):
        """Release the lock after a pre-dispatch failure left nothing claimed."""
        prefix = _prefix(prefix)
        self.db.execute('BEGIN IMMEDIATE')
        try:
            self._require_lock(prefix, token)
            claimed = self.db.execute("SELECT COUNT(*) FROM comments WHERE company=? AND agent=? AND issue=? AND state='claimed'", prefix).fetchone()[0]
            claimed += self.db.execute("SELECT COUNT(*) FROM assignments WHERE company=? AND agent=? AND issue=? AND state='claimed'", prefix).fetchone()[0]
            sql = "SELECT COUNT(*) FROM comments WHERE company=? AND agent=? AND issue=? AND state='pending' AND reason IS NULL"
            params = list(prefix)
            if exclude_ids:
                sql += " AND comment NOT IN (" + ",".join(['?'] * len(exclude_ids)) + ")"
                params.extend(exclude_ids)
            pending = self.db.execute(sql, params).fetchone()[0]
            if not exclude_assignment:
                pending += self.db.execute("SELECT COUNT(*) FROM assignments WHERE company=? AND agent=? AND issue=? AND state='pending'", prefix).fetchone()[0]
            if claimed or pending:
                self.db.execute('COMMIT')
                return False
            self.db.execute('DELETE FROM issue_locks WHERE company=? AND agent=? AND issue=? AND token=?', (*prefix, token))
            self.db.execute('COMMIT')
            return True
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    # -- operator inspection and reconciliation --------------------------

    def list_open(self):
        return self.db.execute("SELECT company,agent,issue FROM issue_locks UNION SELECT company,agent,issue FROM comments WHERE state IN ('pending','claimed','quarantined') UNION SELECT company,agent,issue FROM assignments WHERE state IN ('pending','claimed') ORDER BY 1,2,3").fetchall()

    def list_recovery_candidates(self, company, agent):
        """List actionable prefixes only; unresolved claims require human reconciliation."""
        if not isinstance(company, str) or not company.strip() or not isinstance(agent, str) or not agent.strip():
            raise ValueError('company and agent required')
        return self.db.execute("""
            SELECT company, agent, issue FROM (
              SELECT company, agent, issue FROM comments WHERE state='pending'
              UNION SELECT company, agent, issue FROM assignments WHERE state='pending'
            ) AS work
            WHERE company=? AND agent=?
              AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.company=work.company AND c.agent=work.agent AND c.issue=work.issue AND c.state='claimed')
              AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.company=work.company AND a.agent=work.agent AND a.issue=work.issue AND a.state='claimed')
            ORDER BY issue
        """, (company, agent)).fetchall()

    def status(self, prefix):
        prefix = _prefix(prefix)
        lock = self.db.execute('SELECT token FROM issue_locks WHERE company=? AND agent=? AND issue=?', prefix).fetchone()
        rows = self.db.execute("SELECT comment,state,reason,created_at,token FROM comments WHERE company=? AND agent=? AND issue=? AND state != 'completed' ORDER BY created_at,comment", prefix).fetchall()
        assignment = self.db.execute('SELECT state, token FROM assignments WHERE company=? AND agent=? AND issue=?', prefix).fetchone()
        return {'lock': lock[0] if lock else None, 'comments': rows, 'assignment': assignment}

    def operator_resolve(self, prefix, kind, event_id, expected_state, new_state):
        """Manual correction after quiescing workers and checking the peer."""
        prefix = _prefix(prefix)
        if expected_state not in ('claimed', 'quarantined', 'pending') or new_state not in ('pending', 'completed'):
            raise ValueError('unsupported explicit reconciliation')
        if kind == 'comment':
            if new_state == 'pending':
                cur = self.db.execute("UPDATE comments SET state='pending', token=NULL WHERE company=? AND agent=? AND issue=? AND comment=? AND state=? AND reason IS NULL AND created_at IS NOT NULL AND body IS NOT NULL AND length(trim(body)) > 0", (*prefix, event_id, expected_state))
            else:
                cur = self.db.execute("UPDATE comments SET state='completed', token=NULL WHERE company=? AND agent=? AND issue=? AND comment=? AND state=?", (*prefix, event_id, expected_state))
        elif kind == 'assignment' and expected_state == 'claimed':
            if new_state == 'completed':
                cur = self.db.execute("DELETE FROM assignments WHERE company=? AND agent=? AND issue=? AND state='claimed'", prefix)
            else:
                cur = self.db.execute("UPDATE assignments SET state='pending', token=NULL WHERE company=? AND agent=? AND issue=? AND state='claimed'", prefix)
        else:
            raise ValueError('invalid reconciliation target')
        return cur.rowcount == 1

    def operator_unlock(self, prefix, expected_token):
        prefix = _prefix(prefix)
        self.db.execute('BEGIN IMMEDIATE')
        try:
            claimed = self.db.execute("SELECT COUNT(*) FROM comments WHERE company=? AND agent=? AND issue=? AND state='claimed'", prefix).fetchone()[0]
            claimed += self.db.execute("SELECT COUNT(*) FROM assignments WHERE company=? AND agent=? AND issue=? AND state='claimed'", prefix).fetchone()[0]
            if claimed:
                raise ValueError('unresolved claimed event')
            cur = self.db.execute('DELETE FROM issue_locks WHERE company=? AND agent=? AND issue=? AND token=?', (*prefix, expected_token))
            self.db.execute('COMMIT')
            return cur.rowcount == 1
        except BaseException:
            self.db.execute('ROLLBACK')
            raise


from comment_journal_recovery import accept as _recovery_accept, acquire as _recovery_acquire, release_assignment as _recovery_release_assignment, release_comment as _recovery_release_comment, renew as _recovery_renew


def _main():
    import json
    import sys
    data = json.load(sys.stdin)
    journal = CommentJournal(data['path'], data['cutover'], initialize=data['op'] == 'init')
    try:
        if data['op'] == 'init':
            value = True
        elif data['op'] == 'register':
            journal.register(data['prefix'], data['ids'])
            value = True
        elif data['op'] == 'awaiting_verification':
            value = journal.awaiting_verification(data['prefix'])
        elif data['op'] == 'request_assignment':
            journal.request_assignment(data['prefix'])
            value = True
        elif data['op'] == 'accept':
            value = _recovery_accept(journal, data['prefix'], data['items'], data.get('leaseSec'))
        elif data['op'] == 'claim_next':
            value = journal.claim_next(data['prefix'], data['token'], data.get('exclude') or [], bool(data.get('excludeAssignment')))
        elif data['op'] == 'load_session':
            value = journal.load_session(data['prefix'], data['token'])
        elif data['op'] == 'complete_comment':
            value = journal.complete_comment(data['key'], data['token'], data.get('session'))
        elif data['op'] == 'release_comment':
            value = _recovery_release_comment(journal, data['key'], data['token'], data.get('maxAttempts'))
        elif data['op'] == 'complete_assignment':
            value = journal.complete_assignment(data['prefix'], data['token'], data.get('session'))
        elif data['op'] == 'release_assignment':
            value = _recovery_release_assignment(journal, data['prefix'], data['token'], data.get('maxAttempts'))
        elif data['op'] == 'end':
            value = journal.end(data['prefix'], data['token'])
        elif data['op'] == 'abandon':
            value = journal.abandon(data['prefix'], data['token'], data.get('exclude') or [], bool(data.get('excludeAssignment')))
        elif data['op'] == 'acquire':
            value = _recovery_acquire(journal, data['prefix'], data.get('leaseSec'))
        elif data['op'] == 'renew_lock':
            value = _recovery_renew(journal, data['prefix'], data['token'], data.get('leaseSec'))
        elif data['op'] == 'list_open':
            value = journal.list_open()
        elif data['op'] == 'list_recovery_candidates':
            value = journal.list_recovery_candidates(data['company'], data['agent'])
        elif data['op'] == 'status':
            value = journal.status(data['prefix'])
        elif data['op'] == 'operator_resolve':
            value = journal.operator_resolve(data['prefix'], data['kind'], data.get('eventId'), data['expectedState'], data['newState'])
        elif data['op'] == 'operator_unlock':
            value = journal.operator_unlock(data['prefix'], data['expectedToken'])
        elif data['op'] == 'operator_clear_session':
            value = journal.operator_clear_session(data['prefix'])
        else:
            raise ValueError('unknown journal operation')
        json.dump(value, sys.stdout)
    finally:
        journal.close()


if __name__ == '__main__':
    _main()
