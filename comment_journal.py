"""SQLite journal for the experimental opt-in durable comment path.

This module requires a single shared database on a local filesystem. A claim is
never automatically released, including after process death. It does not
establish ownership or send anything to a peer; callers must do those things.
"""
from datetime import datetime, timezone
import os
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
            self.db.execute('CREATE TABLE IF NOT EXISTS comments (company TEXT NOT NULL, agent TEXT NOT NULL, issue TEXT NOT NULL, comment TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN (\'pending\',\'claimed\',\'completed\',\'quarantined\')), token TEXT, reason TEXT, created_at TEXT, PRIMARY KEY(company,agent,issue,comment))')
            self.db.execute("CREATE TABLE IF NOT EXISTS assignments (company TEXT NOT NULL, agent TEXT NOT NULL, issue TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','claimed','completed')), token TEXT, PRIMARY KEY(company,agent,issue))")
            self.db.execute('CREATE TABLE IF NOT EXISTS issue_locks (company TEXT NOT NULL, agent TEXT NOT NULL, issue TEXT NOT NULL, token TEXT NOT NULL, PRIMARY KEY(company,agent,issue))')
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

    def register_batch(self, prefix, ids, *, assignment=False):
        """Record explicit IDs before any network read, including competing wakes."""
        if not isinstance(prefix, (tuple, list)) or len(prefix) != 3:
            raise ValueError('invalid issue prefix')
        self.db.execute('BEGIN IMMEDIATE')
        try:
            for event_id in ids:
                key = _key([*prefix, event_id])
                self.db.execute("INSERT OR IGNORE INTO comments VALUES (?,?,?,?, 'pending',NULL,'awaiting_verification',NULL)", key)
            if assignment:
                self.db.execute("INSERT OR IGNORE INTO assignments VALUES (?,?,?,'pending',NULL)", prefix)
            self.db.execute('COMMIT')
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def begin_batch(self, prefix, items, *, assignment=False):
        """Register the entire explicit batch and acquire a non-expiring issue lock.

        A crash retains the lock and all rows; operator reconciliation is required.
        Concurrent wakes are recorded even when the lock is held, but not dispatched.
        """
        if not isinstance(prefix, (tuple, list)) or len(prefix) != 3:
            raise ValueError('batch prefix must contain company, agent, issue')
        token = uuid.uuid4().hex
        self.db.execute('BEGIN IMMEDIATE')
        try:
            for item in items:
                key = _key([*prefix, item['id']])
                reason = None
                if item.get('verified') is not True:
                    reason = 'unverified'
                else:
                    try:
                        if _instant(item.get('createdAt')) < self.cutover:
                            reason = 'before_cutover'
                    except ValueError:
                        reason = 'missing_or_invalid_time'
                state = 'quarantined' if reason else 'pending'
                stamp = item.get('createdAt')
                self.db.execute('INSERT OR IGNORE INTO comments VALUES (?,?,?,?,?,?,?,?)', (*key, state, None, reason, stamp if isinstance(stamp, str) else None))
            if assignment:
                self.db.execute("INSERT OR IGNORE INTO assignments VALUES (?,?,?,'pending',NULL)", prefix)
            for item in items:
                key = _key([*prefix, item['id']])
                reason = None
                if item.get('verified') is not True:
                    reason = 'unverified'
                else:
                    try:
                        if _instant(item.get('createdAt')) < self.cutover:
                            reason = 'before_cutover'
                    except ValueError:
                        reason = 'missing_or_invalid_time'
                self.db.execute("UPDATE comments SET state=?,reason=?,created_at=? WHERE company=? AND agent=? AND issue=? AND comment=? AND state='pending' AND reason='awaiting_verification'", ('quarantined' if reason else 'pending', reason, item.get('createdAt'), *key))
            current = {item['id'] for item in items}
            older = self.db.execute("SELECT comment FROM comments WHERE company=? AND agent=? AND issue=? AND state != 'completed'", prefix).fetchall()
            if any(row[0] not in current for row in older):
                self.db.execute('COMMIT')
                return None
            cur = self.db.execute('INSERT OR IGNORE INTO issue_locks VALUES (?,?,?,?)', (*prefix, token))
            acquired = bool(cur.rowcount)
            states = [self.db.execute('SELECT state,reason FROM comments WHERE company=? AND agent=? AND issue=? AND comment=?', (*prefix, item['id'])).fetchone() for item in items]
            self.db.execute('COMMIT')
            return {'token': token, 'states': states} if acquired else None
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def _batch_has_extra(self, prefix, batch_ids):
        if not isinstance(batch_ids, list):
            raise ValueError('batch IDs required')
        known = set(batch_ids)
        return any(row[0] not in known for row in self.db.execute(
            "SELECT comment FROM comments WHERE company=? AND agent=? AND issue=? AND state != 'completed'", prefix))

    def claim_pending(self, key, batch_token, batch_ids):
        key = _key(key)
        self.db.execute('BEGIN IMMEDIATE')
        try:
            lock = self.db.execute('SELECT token FROM issue_locks WHERE company=? AND agent=? AND issue=?', key[:3]).fetchone()
            if not lock or lock[0] != batch_token:
                raise ValueError('issue lock not held')
            if self._batch_has_extra(key[:3], batch_ids):
                self.db.execute('COMMIT')
                return ('queue_changed', None, 'additional event registered')
            state, reason = self.db.execute('SELECT state,reason FROM comments WHERE company=? AND agent=? AND issue=? AND comment=?', key).fetchone()
            if state == 'pending':
                token = uuid.uuid4().hex
                self.db.execute("UPDATE comments SET state='claimed',token=? WHERE company=? AND agent=? AND issue=? AND comment=?", (token, *key))
                result = ('claimed', token, None)
            else:
                result = ('in_flight_or_unknown' if state == 'claimed' else state, None, reason)
            self.db.execute('COMMIT')
            return result
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def claim_assignment(self, prefix, batch_token, batch_ids):
        self.db.execute('BEGIN IMMEDIATE')
        try:
            lock = self.db.execute('SELECT token FROM issue_locks WHERE company=? AND agent=? AND issue=?', prefix).fetchone()
            if not lock or lock[0] != batch_token:
                raise ValueError('issue lock not held')
            if self._batch_has_extra(prefix, batch_ids):
                self.db.execute('COMMIT')
                return ['queue_changed', None]
            row = self.db.execute('SELECT state FROM assignments WHERE company=? AND agent=? AND issue=?', prefix).fetchone()
            if not row:
                raise ValueError('assignment not registered')
            if row[0] == 'pending':
                token = uuid.uuid4().hex
                self.db.execute("UPDATE assignments SET state='claimed',token=? WHERE company=? AND agent=? AND issue=?", (token, *prefix))
                result = ['claimed', token]
            else:
                result = [row[0], None]
            self.db.execute('COMMIT')
            return result
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def complete_assignment(self, prefix, token):
        return self.db.execute("UPDATE assignments SET state='completed',token=NULL WHERE company=? AND agent=? AND issue=? AND state='claimed' AND token=?", (*prefix, token)).rowcount == 1

    def list_open(self):
        return self.db.execute("SELECT company,agent,issue FROM issue_locks UNION SELECT company,agent,issue FROM comments WHERE state != 'completed' UNION SELECT company,agent,issue FROM assignments WHERE state != 'completed' ORDER BY 1,2,3").fetchall()

    def status(self, prefix):
        lock = self.db.execute('SELECT token FROM issue_locks WHERE company=? AND agent=? AND issue=?', prefix).fetchone()
        rows = self.db.execute('SELECT comment,state,reason,created_at,token FROM comments WHERE company=? AND agent=? AND issue=? AND state != ? ORDER BY created_at,comment', (*prefix, 'completed')).fetchall()
        assignment = self.db.execute('SELECT state,token FROM assignments WHERE company=? AND agent=? AND issue=?', prefix).fetchone()
        return {'lock': lock[0] if lock else None, 'comments': rows, 'assignment': assignment}

    def end_batch(self, prefix, batch_token):
        # Atomic with registration: concurrent wake cannot be stranded silently.
        self.db.execute('BEGIN IMMEDIATE')
        try:
            blocked = self.db.execute("SELECT 1 FROM comments WHERE company=? AND agent=? AND issue=? AND state != 'completed' LIMIT 1", prefix).fetchone()
            blocked = blocked or self.db.execute("SELECT 1 FROM assignments WHERE company=? AND agent=? AND issue=? AND state != 'completed'", prefix).fetchone()
            if blocked:
                self.db.execute('COMMIT')
                return False
            cur = self.db.execute('DELETE FROM issue_locks WHERE company=? AND agent=? AND issue=? AND token=?', (*prefix, batch_token))
            self.db.execute('COMMIT')
            return cur.rowcount == 1
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def operator_resolve(self, prefix, kind, event_id, expected_state, new_state):
        # Only an operator, after quiescing workers and checking peer/Paperclip,
        # may assert whether an ambiguous external effect happened.
        if expected_state not in ('claimed', 'quarantined', 'completed') or new_state not in ('pending', 'completed'):
            raise ValueError('unsupported explicit reconciliation')
        if kind == 'comment':
            reason = 'awaiting_verification' if new_state == 'pending' else None
            cur = self.db.execute('UPDATE comments SET state=?,token=NULL,reason=? WHERE company=? AND agent=? AND issue=? AND comment=? AND state=?', (new_state, reason, *prefix, event_id, expected_state))
        elif kind == 'assignment' and expected_state != 'quarantined':
            cur = self.db.execute('UPDATE assignments SET state=?,token=NULL WHERE company=? AND agent=? AND issue=? AND state=?', (new_state, *prefix, expected_state))
        else:
            raise ValueError('invalid reconciliation target')
        return cur.rowcount == 1

    def operator_unlock(self, prefix, expected_token):
        # Quiescence and verification of ambiguous claims are operator duties.
        self.db.execute('BEGIN IMMEDIATE')
        try:
            ambiguous = self.db.execute("SELECT 1 FROM comments WHERE company=? AND agent=? AND issue=? AND state IN ('claimed','quarantined') LIMIT 1", prefix).fetchone()
            ambiguous = ambiguous or self.db.execute("SELECT 1 FROM assignments WHERE company=? AND agent=? AND issue=? AND state='claimed'", prefix).fetchone()
            if ambiguous:
                raise ValueError('unresolved claimed or quarantined event')
            cur = self.db.execute('DELETE FROM issue_locks WHERE company=? AND agent=? AND issue=? AND token=?', (*prefix, expected_token))
            self.db.execute('COMMIT')
            return cur.rowcount == 1
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def claim(self, key, created_at, *, verified):
        """Return (state, token). Only a newly claimed state carries a token.

        The caller must pass verified=True only after authoritative issue and
        comment ownership and identity checks. An unverified, old, absent or
        malformed timestamp is permanently quarantined, not automatically retried.
        Existing claims are returned as ambiguous, never handed a new token.
        """
        key = _key(key)
        reason = None
        if verified is not True:
            reason = 'unverified'
        else:
            try:
                created = _instant(created_at)
                if created < self.cutover:
                    reason = 'before_cutover'
            except ValueError:
                reason = 'missing_or_invalid_time'
        state = 'quarantined' if reason else 'claimed'
        token = None if reason else uuid.uuid4().hex
        self.db.execute('BEGIN IMMEDIATE')
        try:
            cur = self.db.execute('INSERT OR IGNORE INTO comments VALUES (?,?,?,?,?,?,?,?)', (*key, state, token, reason, created_at if isinstance(created_at, str) else None))
            if cur.rowcount:
                result = (state, token, reason)
            else:
                old_state, old_reason = self.db.execute('SELECT state,reason FROM comments WHERE company=? AND agent=? AND issue=? AND comment=?', key).fetchone()
                result = ('in_flight_or_unknown' if old_state == 'claimed' else old_state, None, old_reason)
            self.db.execute('COMMIT')
            return result
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def complete(self, key, token):
        """Record success only for the process holding the original claim token."""
        key = _key(key)
        if not isinstance(token, str) or not token:
            raise ValueError('claim token required')
        cur = self.db.execute("UPDATE comments SET state='completed', token=NULL WHERE company=? AND agent=? AND issue=? AND comment=? AND state='claimed' AND token=?", (*key, token))
        return cur.rowcount == 1


def _main():
    import json
    import sys
    data = json.load(sys.stdin)
    journal = CommentJournal(data['path'], data['cutover'], initialize=data['op'] == 'init')
    try:
        if data['op'] == 'init':
            value = True
        elif data['op'] == 'register_batch':
            journal.register_batch(data['prefix'], data['ids'], assignment=data.get('assignment') is True)
            value = True
        elif data['op'] == 'begin_batch':
            value = journal.begin_batch(data['prefix'], data['items'], assignment=data.get('assignment') is True)
        elif data['op'] == 'list_open':
            value = journal.list_open()
        elif data['op'] == 'status':
            value = journal.status(data['prefix'])
        elif data['op'] == 'operator_resolve':
            value = journal.operator_resolve(data['prefix'], data['kind'], data.get('eventId'), data['expectedState'], data['newState'])
        elif data['op'] == 'operator_unlock':
            value = journal.operator_unlock(data['prefix'], data['expectedToken'])
        elif data['op'] == 'claim_assignment':
            value = journal.claim_assignment(data['prefix'], data['batchToken'], data['batchIds'])
        elif data['op'] == 'complete_assignment':
            value = journal.complete_assignment(data['prefix'], data['token'])
        elif data['op'] == 'claim_pending':
            value = journal.claim_pending(data['key'], data['batchToken'], data['batchIds'])
        elif data['op'] == 'end_batch':
            value = journal.end_batch(data['prefix'], data['batchToken'])
        elif data['op'] == 'claim':
            value = journal.claim(data['key'], data.get('createdAt'), verified=data.get('verified'))
        elif data['op'] == 'complete':
            value = journal.complete(data['key'], data['token'])
        else:
            raise ValueError('unknown journal operation')
        json.dump(value, sys.stdout)
    finally:
        journal.close()


if __name__ == '__main__':
    _main()
