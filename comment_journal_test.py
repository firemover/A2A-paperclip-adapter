import multiprocessing
import os
import tempfile
import unittest
from comment_journal import CommentJournal

CUTOVER = '2099-12-21T12:00:00Z'
PREFIX = ('company', 'agent', 'issue')
KEY = (*PREFIX, 'comment')
ITEM = dict(id='comment', createdAt='2099-12-21T12:01:00Z', verified=True)


def item(ident, created='2099-12-21T12:01:00Z'):
    return dict(id=ident, createdAt=created, verified=True)


def race(path, gate, output, token):
    journal = CommentJournal(path, CUTOVER)
    gate.wait()
    claim = journal.claim_next(PREFIX, token)
    output.put('claimed' if claim else 'none')
    journal.close()


def finish_then_crash(path, token):
    journal = CommentJournal(path, CUTOVER)
    if not journal.complete_comment(KEY, token, {'contextId': 'checkpoint'}):
        os._exit(2)
    os._exit(0)


class JournalTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'journal.db')
        CommentJournal(self.path, CUTOVER, initialize=True).close()

    def tearDown(self):
        self.tmp.cleanup()

    def open(self):
        return CommentJournal(self.path, CUTOVER)

    def test_claim_complete_and_scoping(self):
        j = self.open()
        j.register(PREFIX, ['comment'])
        accepted = j.accept(PREFIX, [ITEM])
        self.assertTrue(accepted['token'])
        claimed = j.claim_next(PREFIX, accepted['token'])
        self.assertEqual((claimed['kind'], claimed['id']), ('comment', 'comment'))
        self.assertIsNone(j.claim_next(PREFIX, accepted['token']))
        self.assertFalse(j.complete_comment(KEY, 'wrong'))
        self.assertTrue(j.complete_comment(KEY, claimed['token']))
        self.assertFalse(j.complete_comment(KEY, claimed['token']))
        self.assertIsNone(j.claim_next(PREFIX, accepted['token']))
        self.assertTrue(j.end(PREFIX, accepted['token'])['released'])
        j.close()

    def test_checkpoint_and_completion_are_atomic(self):
        j = self.open()
        j.register(PREFIX, ['comment'])
        lock = j.accept(PREFIX, [ITEM])['token']
        claim = j.claim_next(PREFIX, lock)
        with self.assertRaises((ValueError, TypeError)):
            j.complete_comment(KEY, claim['token'], {'bad': float('nan')})
        self.assertEqual(j.status(PREFIX)['comments'][0][1], 'claimed')
        self.assertIsNone(j.load_session(PREFIX, lock))
        self.assertFalse(j.complete_comment(KEY, 'wrong', {'contextId': 'wrong'}))
        self.assertIsNone(j.load_session(PREFIX, lock))
        self.assertTrue(j.complete_comment(KEY, claim['token'], {'contextId': 'new'}))
        j.close()
        j = self.open()
        self.assertEqual(j.load_session(PREFIX, lock), {'contextId': 'new'})
        with self.assertRaises(ValueError):
            j.operator_clear_session(PREFIX)
        self.assertTrue(j.end(PREFIX, lock)['released'])
        self.assertTrue(j.operator_clear_session(PREFIX))
        new_lock = j.accept(PREFIX, [])['token']
        self.assertIsNone(j.load_session(PREFIX, new_lock))
        self.assertTrue(j.end(PREFIX, new_lock)['released'])
        j.close()

    def test_checkpoint_survives_abrupt_exit_after_completion(self):
        j = self.open()
        j.register(PREFIX, ['comment'])
        lock = j.accept(PREFIX, [ITEM])['token']
        claim = j.claim_next(PREFIX, lock)
        j.close()
        proc = multiprocessing.Process(target=finish_then_crash, args=(self.path, claim['token']))
        proc.start()
        proc.join(10)
        self.assertEqual(proc.exitcode, 0)
        j = self.open()
        self.assertEqual(j.load_session(PREFIX, lock), {'contextId': 'checkpoint'})
        self.assertEqual(j.status(PREFIX)['comments'], [])
        self.assertTrue(j.operator_unlock(PREFIX, lock))
        next_lock = j.accept(PREFIX, [])['token']
        self.assertEqual(j.load_session(PREFIX, next_lock), {'contextId': 'checkpoint'})
        self.assertTrue(j.end(PREFIX, next_lock)['released'])
        j.close()

    def test_quarantine_is_sticky_and_does_not_block(self):
        j = self.open()
        ids = ['before', 'undated', 'unverified', 'wrong', 'good']
        j.register(PREFIX, ids)
        accepted = j.accept(PREFIX, [
            item('before', '2000-01-01T00:00:00Z'),
            dict(id='undated', verified=True, createdAt=None),
            dict(id='unverified', verified=False, createdAt=CUTOVER),
            dict(id='wrong', verified=False, createdAt=CUTOVER),
            item('good'),
        ])
        self.assertEqual([row[0] for row in accepted['quarantined']], ['before', 'undated', 'unverified', 'wrong'])
        self.assertEqual(accepted['pending'], 1)
        self.assertEqual(j.claim_next(PREFIX, accepted['token'])['id'], 'good')
        # A second verification never changes a quarantined row.
        j.accept(PREFIX, [item('before', CUTOVER)])
        rows = dict(j.db.execute('SELECT comment,state FROM comments'))
        self.assertEqual(rows['before'], 'quarantined')
        j.close()

    def test_cutover_is_immutable_and_normalized(self):
        j = self.open()
        j.close()
        CommentJournal(self.path, '2099-12-21T13:00:00+01:00').close()
        with self.assertRaises(ValueError):
            CommentJournal(self.path, '2099-12-21T13:00:00Z')
        with self.assertRaises(ValueError):
            CommentJournal('relative.db', CUTOVER)

    def test_missing_or_uninitialized_database_fails_closed(self):
        missing = os.path.join(self.tmp.name, 'missing.db')
        with self.assertRaises(ValueError):
            CommentJournal(missing, CUTOVER)
        self.assertFalse(os.path.exists(missing))
        with self.assertRaises(ValueError):
            CommentJournal(missing, '2000-01-01T00:00:00Z', initialize=True)
        self.assertFalse(os.path.exists(missing))
        with self.assertRaises(FileExistsError):
            CommentJournal(self.path, CUTOVER, initialize=True)

    def test_claim_survives_process_death_and_blocks_other_workers(self):
        j = self.open()
        j.register(PREFIX, ['comment'])
        accepted = j.accept(PREFIX, [ITEM])
        claim = j.claim_next(PREFIX, accepted['token'])
        self.assertEqual(claim['id'], 'comment')
        j.close()
        j = self.open()
        again = j.accept(PREFIX, [])
        self.assertIsNone(again['token'])
        self.assertEqual(again['claimed'], 1)
        with self.assertRaises(ValueError):
            j.claim_next(PREFIX, 'not-the-lock-token')
        self.assertIsNone(j.claim_next(PREFIX, accepted['token']))
        self.assertEqual(j.end(PREFIX, accepted['token']), {'released': False, 'pending': 0, 'claimed': 1})
        j.close()

    def test_order_and_concurrent_registration_drain_under_lock(self):
        j = self.open()
        j.register(PREFIX, ['late', 'early'])
        accepted = j.accept(PREFIX, [item('late', '2099-12-21T12:03:00Z'), item('early', '2099-12-21T12:01:00Z')])
        first = j.claim_next(PREFIX, accepted['token'])
        self.assertEqual(first['id'], 'early')
        # A second wake registers while the first worker holds the lock.
        j.register(PREFIX, ['mid'])
        second_wake = j.accept(PREFIX, [item('mid', '2099-12-21T12:02:00Z')])
        self.assertIsNone(second_wake['token'])
        self.assertEqual(second_wake['pending'], 2)
        self.assertTrue(j.complete_comment((*PREFIX, 'early'), first['token']))
        second = j.claim_next(PREFIX, accepted['token'])
        self.assertEqual(second['id'], 'mid')
        self.assertTrue(j.complete_comment((*PREFIX, 'mid'), second['token']))
        third = j.claim_next(PREFIX, accepted['token'])
        self.assertEqual(third['id'], 'late')
        self.assertTrue(j.complete_comment((*PREFIX, 'late'), third['token']))
        self.assertIsNone(j.claim_next(PREFIX, accepted['token']))
        self.assertTrue(j.end(PREFIX, accepted['token'])['released'])
        j.close()

    def test_assignment_requests_repeat_and_release(self):
        j = self.open()
        j.request_assignment(PREFIX)
        accepted = j.accept(PREFIX, [])
        claim = j.claim_next(PREFIX, accepted['token'])
        self.assertEqual(claim['kind'], 'assignment')
        j.request_assignment(PREFIX)  # duplicate request while in flight is ignored
        self.assertIsNone(j.claim_next(PREFIX, accepted['token']))
        self.assertTrue(j.release_assignment(PREFIX, claim['token']))
        again = j.claim_next(PREFIX, accepted['token'])
        self.assertEqual(again['kind'], 'assignment')
        self.assertTrue(j.complete_assignment(PREFIX, again['token']))
        self.assertTrue(j.end(PREFIX, accepted['token'])['released'])
        # A later assignment wake requests work again after completion.
        j.request_assignment(PREFIX)
        later = j.accept(PREFIX, [])
        self.assertIsNotNone(j.claim_next(PREFIX, later['token']))
        j.close()

    def test_released_claim_is_claimable_again(self):
        j = self.open()
        j.register(PREFIX, ['a'])
        accepted = j.accept(PREFIX, [item('a')])
        claim = j.claim_next(PREFIX, accepted['token'])
        self.assertTrue(j.release_comment((*PREFIX, 'a'), claim['token']))
        again = j.claim_next(PREFIX, accepted['token'])
        self.assertEqual(again['id'], 'a')
        self.assertTrue(j.complete_comment((*PREFIX, 'a'), again['token']))
        self.assertTrue(j.end(PREFIX, accepted['token'])['released'])
        j.close()

    def test_abandon_and_operator_recovery(self):
        j = self.open()
        j.register(PREFIX, ['a', 'b'])
        accepted = j.accept(PREFIX, [item('a'), item('b', '2099-12-21T12:02:00Z')])
        first = j.claim_next(PREFIX, accepted['token'])
        self.assertEqual(j.end(PREFIX, accepted['token']), {'released': False, 'pending': 1, 'claimed': 1})
        with self.assertRaises(ValueError):
            j.operator_unlock(PREFIX, accepted['token'])
        self.assertFalse(j.abandon(PREFIX, accepted['token']))
        self.assertTrue(j.release_comment((*PREFIX, 'a'), first['token']))
        self.assertFalse(j.abandon(PREFIX, accepted['token']))
        self.assertTrue(j.abandon(PREFIX, accepted['token'], ['a', 'b']))
        self.assertEqual(j.list_open(), [PREFIX])
        # operator resolves an uncertain claim to completed and unlocks
        accepted2 = j.accept(PREFIX, [])
        claim = j.claim_next(PREFIX, accepted2['token'])
        self.assertTrue(j.operator_resolve(PREFIX, 'comment', claim['id'], 'claimed', 'completed'))
        self.assertTrue(j.operator_unlock(PREFIX, accepted2['token']))
        self.assertEqual(j.status(PREFIX)['lock'], None)
        j.close()

    def test_abandon_does_not_strand_concurrent_verified_arrival(self):
        j = self.open()
        j.register(PREFIX, ['failed'])
        acc = j.accept(PREFIX, [item('failed')])
        claim = j.claim_next(PREFIX, acc['token'])
        j.release_comment((*PREFIX, 'failed'), claim['token'])
        self.assertIsNone(j.claim_next(PREFIX, acc['token'], ['failed']))
        self.assertFalse(j.end(PREFIX, acc['token'])['released'])
        other = self.open()
        other.register(PREFIX, ['new'])
        self.assertIsNone(other.accept(PREFIX, [item('new')])['token'])
        self.assertFalse(j.abandon(PREFIX, acc['token'], ['failed']))
        new = j.claim_next(PREFIX, acc['token'], ['failed'])
        self.assertEqual(new['id'], 'new')
        j.complete_comment((*PREFIX, 'new'), new['token'])
        self.assertTrue(j.abandon(PREFIX, acc['token'], ['failed']))
        other.close()
        j.close()

    def test_awaiting_verification_retrieval_and_safe_reconciliation(self):
        j = self.open()
        j.register(PREFIX, ['awaiting', 'bad', 'valid'])
        j.accept(PREFIX, [dict(id='bad', verified=False), dict(id='valid', verified=True, createdAt=CUTOVER, body='original')])
        self.assertEqual(j.awaiting_verification(PREFIX), ['awaiting'])
        self.assertFalse(j.operator_resolve(PREFIX, 'comment', 'bad', 'quarantined', 'pending'))
        lock = j.status(PREFIX)['lock']
        claim = j.claim_next(PREFIX, lock)
        self.assertEqual(claim['id'], 'valid')
        self.assertTrue(j.operator_resolve(PREFIX, 'comment', 'valid', 'claimed', 'pending'))
        j.accept(PREFIX, [dict(id='awaiting', verified=True, createdAt=CUTOVER, body='recovered')])
        self.assertEqual(j.awaiting_verification(PREFIX), [])
        j.close()

    def test_two_processes_claim_only_once(self):
        j = self.open()
        j.register(PREFIX, ['comment'])
        accepted = j.accept(PREFIX, [ITEM])
        j.close()
        gate = multiprocessing.Event()
        output = multiprocessing.Queue()
        processes = [multiprocessing.Process(target=race, args=(self.path, gate, output, accepted['token'])) for _ in range(8)]
        for process in processes:
            process.start()
        gate.set()
        results = [output.get(timeout=15) for _ in processes]
        for process in processes:
            process.join(15)
            self.assertEqual(process.exitcode, 0)
        self.assertEqual(results.count('claimed'), 1)
        self.assertEqual(results.count('none'), 7)


    def test_verified_snapshot_is_stored_and_returned(self):
        j = self.open()
        j.register(PREFIX, ['c'])
        accepted = j.accept(PREFIX, [dict(id='c', createdAt=CUTOVER, verified=True, body='original body', author='agent-x')])
        claim = j.claim_next(PREFIX, accepted['token'])
        self.assertEqual((claim['body'], claim['author']), ('original body', 'agent-x'))
        j.close()

    def test_quarantine_visibility_and_assignment_resolution(self):
        j = self.open()
        j.register(PREFIX, ['bad'])
        accepted = j.accept(PREFIX, [dict(id='bad', verified=False, createdAt=CUTOVER)])
        self.assertIsNotNone(accepted['token'])
        self.assertEqual(j.list_open(), [PREFIX])
        self.assertIsNone(j.claim_next(PREFIX, accepted['token']))
        self.assertTrue(j.end(PREFIX, accepted['token'])['released'])
        self.assertEqual(j.list_open(), [PREFIX])
        self.assertTrue(j.operator_resolve(PREFIX, 'comment', 'bad', 'quarantined', 'completed'))
        self.assertEqual(j.list_open(), [])
        j.request_assignment(PREFIX)
        acc = j.accept(PREFIX, [])
        claim = j.claim_next(PREFIX, acc['token'])
        self.assertEqual(claim['kind'], 'assignment')
        self.assertTrue(j.operator_resolve(PREFIX, 'assignment', None, 'claimed', 'completed'))
        self.assertIsNone(j.status(PREFIX)['assignment'])
        self.assertTrue(j.operator_unlock(PREFIX, acc['token']))
        self.assertIsNone(j.status(PREFIX)['lock'])
        j.close()

    def test_claim_next_excludes_failed_items(self):
        j = self.open()
        j.register(PREFIX, ['a', 'b'])
        accepted = j.accept(PREFIX, [item('a'), item('b', '2099-12-21T12:02:00Z')])
        first = j.claim_next(PREFIX, accepted['token'])
        self.assertEqual(first['id'], 'a')
        self.assertTrue(j.release_comment((*PREFIX, 'a'), first['token']))
        second = j.claim_next(PREFIX, accepted['token'], ['a'])
        self.assertEqual(second['id'], 'b')
        j.close()


if __name__ == '__main__':
    unittest.main()


class RecoveryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'journal.db')
        CommentJournal(self.path, CUTOVER, initialize=True).close()
        self.journal = CommentJournal(self.path, CUTOVER)

    def tearDown(self):
        self.journal.close()
        self.tmp.cleanup()

    def accept_one(self, ident):
        from comment_journal_recovery import accept
        self.journal.register(PREFIX, [ident])
        ids = self.journal.awaiting_verification(PREFIX)
        return accept(self.journal, PREFIX, [item(i) for i in ids], lease_sec=60)

    def expire_lease(self):
        self.journal.db.execute("UPDATE issue_leases SET expires_at='2000-01-01T00:00:00.000000+00:00'")
        self.journal.db.commit()

    def test_acquire_creates_lock_and_renew_extends_lease(self):
        from comment_journal_recovery import acquire, renew
        got = acquire(self.journal, PREFIX, lease_sec=30)
        self.assertTrue(got['token'])
        self.assertFalse(got['takeover'])
        self.assertEqual(got['claimed'], 0)
        self.assertTrue(renew(self.journal, PREFIX, got['token'], lease_sec=60))
        self.assertFalse(renew(self.journal, PREFIX, 'wrong-token', lease_sec=60))
        again = acquire(self.journal, PREFIX, lease_sec=30)
        self.assertIsNone(again['token'])
        self.assertEqual(again['claimed'], 0)

    def test_expired_lock_takeover_only_without_claims(self):
        from comment_journal_recovery import accept, acquire
        first = self.accept_one('comment')
        self.assertTrue(first['token'])
        self.assertIsNone(acquire(self.journal, PREFIX, lease_sec=30)['token'])
        self.expire_lease()
        second = acquire(self.journal, PREFIX, lease_sec=30)
        self.assertTrue(second['token'])
        self.assertTrue(second['takeover'])
        claimed = self.journal.claim_next(PREFIX, second['token'])
        self.assertEqual(claimed['kind'], 'comment')
        self.expire_lease()
        blocked = acquire(self.journal, PREFIX, lease_sec=30)
        self.assertIsNone(blocked['token'])
        self.assertEqual(blocked['claimed'], 1)

    def test_release_quarantines_after_max_attempts(self):
        from comment_journal_recovery import release_comment
        got = self.accept_one('comment')
        token = got['token']
        claim = self.journal.claim_next(PREFIX, token)
        self.assertEqual(claim['kind'], 'comment')
        self.assertTrue(release_comment(self.journal, KEY, claim['token'], 2))
        row = self.journal.db.execute("SELECT state, token FROM comments WHERE comment='comment'").fetchone()
        self.assertEqual(row[0], 'pending')
        claim = self.journal.claim_next(PREFIX, token)
        self.assertEqual(claim['kind'], 'comment')
        self.assertTrue(release_comment(self.journal, KEY, claim['token'], 2))
        row = self.journal.db.execute("SELECT state, reason FROM comments WHERE comment='comment'").fetchone()
        self.assertEqual(row[0], 'quarantined')
        self.assertEqual(row[1], 'max_attempts')
        self.assertIsNone(self.journal.claim_next(PREFIX, token))
        self.assertTrue(self.journal.end(PREFIX, token)['released'])

    def test_release_assignment_quarantines_after_max_attempts(self):
        from comment_journal_recovery import acquire, release_assignment
        token = acquire(self.journal, PREFIX, lease_sec=30)['token']
        self.journal.request_assignment(PREFIX)
        claim = self.journal.claim_next(PREFIX, token)
        self.assertEqual(claim['kind'], 'assignment')
        self.assertTrue(release_assignment(self.journal, PREFIX, claim['token'], 1))
        row = self.journal.db.execute("SELECT state FROM assignments WHERE company='company' AND agent='agent' AND issue='issue'").fetchone()
        self.assertEqual(row[0], 'quarantined')
        self.assertIsNone(self.journal.claim_next(PREFIX, token))
        self.assertTrue(self.journal.end(PREFIX, token)['released'])

    def test_expired_holder_cannot_renew_or_claim_before_takeover(self):
        from comment_journal_recovery import acquire, renew
        got = self.accept_one('comment')
        self.expire_lease()
        self.assertFalse(renew(self.journal, PREFIX, got['token'], 30))
        with self.assertRaisesRegex(ValueError, 'lease missing or expired'):
            self.journal.claim_next(PREFIX, got['token'])
        next_holder = acquire(self.journal, PREFIX, 30)
        self.assertTrue(next_holder['takeover'])
        self.assertEqual(self.journal.claim_next(PREFIX, next_holder['token'])['id'], 'comment')
