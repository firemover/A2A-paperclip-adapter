import multiprocessing
import os
import tempfile
import unittest
from comment_journal import CommentJournal

CUTOVER = '2099-12-21T12:00:00Z'
KEY = ('company', 'agent', 'issue', 'comment')


def race(path, gate, output):
    journal = CommentJournal(path, CUTOVER)
    gate.wait()
    output.put(journal.claim(KEY, '2099-12-21T12:01:00Z', verified=True)[0])
    journal.close()


class JournalTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'journal.db')
        CommentJournal(self.path, CUTOVER, initialize=True).close()

    def tearDown(self):
        self.tmp.cleanup()

    def test_claim_complete_and_scoping(self):
        j = CommentJournal(self.path, CUTOVER)
        state, token, _ = j.claim(KEY, '2099-12-21T12:01:00Z', verified=True)
        self.assertEqual(state, 'claimed')
        self.assertEqual(j.claim(KEY, '2099-12-21T12:01:00Z', verified=True)[0], 'in_flight_or_unknown')
        self.assertFalse(j.complete(KEY, 'wrong'))
        self.assertTrue(j.complete(KEY, token))
        self.assertFalse(j.complete(KEY, token))
        self.assertEqual(j.claim(KEY, '2099-12-21T12:01:00Z', verified=True)[0], 'completed')
        self.assertEqual(j.claim(('company', 'other-agent', 'issue', 'comment'), '2099-12-21T12:01:00Z', verified=True)[0], 'claimed')
        j.close()

    def test_quarantine_is_sticky(self):
        j = CommentJournal(self.path, CUTOVER)
        for i, (date, verified, reason) in enumerate([
            ('2099-12-21T11:59:59Z', True, 'before_cutover'),
            (None, True, 'missing_or_invalid_time'),
            ('2099-12-21T12:01:00', True, 'missing_or_invalid_time'),
            ('2099-12-21T12:01:00Z', False, 'unverified'),
        ]):
            key = (*KEY[:3], str(i))
            self.assertEqual(j.claim(key, date, verified=verified), ('quarantined', None, reason))
            self.assertEqual(j.claim(key, '2099-12-22T00:00:00Z', verified=True), ('quarantined', None, reason))
        self.assertEqual(j.claim(KEY, CUTOVER, verified=True)[0], 'claimed')
        j.close()

    def test_cutover_is_immutable_and_normalized(self):
        j = CommentJournal(self.path, CUTOVER)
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

    def test_claim_survives_process_death(self):
        j = CommentJournal(self.path, CUTOVER)
        state, token, _ = j.claim(KEY, CUTOVER, verified=True)
        self.assertEqual(state, 'claimed')
        j.close()
        j = CommentJournal(self.path, CUTOVER)
        self.assertEqual(j.claim(KEY, CUTOVER, verified=True), ('in_flight_or_unknown', None, None))
        j.close()

    def test_batch_registration_survives_interruption_and_locks_issue(self):
        j = CommentJournal(self.path, CUTOVER)
        items = [dict(id='first', createdAt='2099-12-21T12:01:00Z', verified=True),
                 dict(id='second', createdAt='2099-12-21T12:02:00Z', verified=True)]
        batch = j.begin_batch(KEY[:3], items)
        self.assertIsNotNone(batch)
        self.assertEqual(j.claim_pending((*KEY[:3], 'first'), batch['token'], ['first', 'second'])[0], 'claimed')
        j.close()  # simulate crash while handling the first event
        j = CommentJournal(self.path, CUTOVER)
        self.assertIsNone(j.begin_batch(KEY[:3], [dict(id='third', createdAt=CUTOVER, verified=True)]))
        rows = dict(j.db.execute('SELECT comment,state FROM comments'))
        self.assertEqual(rows, {'first': 'claimed', 'second': 'pending', 'third': 'pending'})
        with self.assertRaises(ValueError):
            j.claim_pending((*KEY[:3], 'second'), 'not-the-lock-token', ['first', 'second'])
        j.close()

    def test_batch_quarantine_and_lock_scope(self):
        j = CommentJournal(self.path, CUTOVER)
        items = [dict(id='old', createdAt='2098-01-01T00:00:00Z', verified=True),
                 dict(id='new', createdAt=CUTOVER, verified=True)]
        token = j.begin_batch(KEY[:3], items)['token']
        self.assertEqual(j.claim_pending((*KEY[:3], 'old'), token, ['old', 'new'])[0], 'quarantined')
        self.assertIsNotNone(j.begin_batch(('company', 'agent', 'other'), items))
        self.assertFalse(j.end_batch(KEY[:3], 'wrong'))
        self.assertFalse(j.end_batch(KEY[:3], token))
        self.assertIn(KEY[:3], j.list_open())
        j.close()

    def test_concurrent_different_ids_operator_recovery_and_crash(self):
        j = CommentJournal(self.path, CUTOVER)
        prefix = KEY[:3]
        item = lambda ident: dict(id=ident, createdAt=CUTOVER, verified=True)
        first = j.begin_batch(prefix, [item('a')])
        state, token, _ = j.claim_pending((*prefix, 'a'), first['token'], ['a'])
        self.assertIsNone(j.begin_batch(prefix, [item('b')]))
        self.assertEqual(state, 'claimed')
        self.assertTrue(j.complete((*prefix, 'a'), token))
        self.assertFalse(j.end_batch(prefix, first['token']))
        j.close()  # crash; the lock and B remain observable after reopen
        j = CommentJournal(self.path, CUTOVER)
        self.assertIn(prefix, j.list_open())
        status = j.status(prefix)
        self.assertEqual([(r[0], r[1]) for r in status['comments']], [('b', 'pending')])
        self.assertFalse(j.operator_unlock(prefix, 'wrong'))
        self.assertTrue(j.operator_unlock(prefix, status['lock']))
        second = j.begin_batch(prefix, [item('b')])
        state, token, _ = j.claim_pending((*prefix, 'b'), second['token'], ['b'])
        self.assertEqual(state, 'claimed')
        j.close()  # uncertain external effect must not be replayed automatically
        j = CommentJournal(self.path, CUTOVER)
        with self.assertRaises(ValueError):
            j.operator_unlock(prefix, second['token'])
        self.assertFalse(j.operator_resolve(prefix, 'comment', 'b', 'quarantined', 'completed'))
        self.assertTrue(j.operator_resolve(prefix, 'comment', 'b', 'claimed', 'completed'))
        self.assertTrue(j.operator_unlock(prefix, second['token']))
        self.assertNotIn(prefix, j.list_open())
        j.close()

    def test_assignment_only_serialized_and_persistent(self):
        j = CommentJournal(self.path, CUTOVER)
        prefix = KEY[:3]
        first = j.begin_batch(prefix, [], assignment=True)
        state, token = j.claim_assignment(prefix, first['token'], [])
        self.assertIsNone(j.begin_batch(prefix, [dict(id='b', createdAt=CUTOVER, verified=True)]))
        self.assertEqual(state, 'claimed')
        self.assertTrue(j.complete_assignment(prefix, token))
        self.assertFalse(j.end_batch(prefix, first['token']))
        self.assertTrue(j.operator_unlock(prefix, first['token']))
        self.assertIsNone(j.begin_batch(prefix, [], assignment=True))
        repeat = j.begin_batch(prefix, [dict(id='b', createdAt=CUTOVER, verified=True)], assignment=True)
        self.assertEqual(j.claim_assignment(prefix, repeat['token'], ['b'])[0], 'completed')
        state, token, _ = j.claim_pending((*prefix, 'b'), repeat['token'], ['b'])
        self.assertEqual(state, 'claimed')
        self.assertTrue(j.complete((*prefix, 'b'), token))
        self.assertTrue(j.end_batch(prefix, repeat['token']))
        j.close()

    def test_concurrent_new_id_blocks_further_claims(self):
        j = CommentJournal(self.path, CUTOVER)
        prefix = KEY[:3]
        item = lambda ident: dict(id=ident, createdAt=CUTOVER, verified=True)
        batch = j.begin_batch(prefix, [item('a')], assignment=True)
        j.register_batch(prefix, ['b'])
        self.assertEqual(j.claim_assignment(prefix, batch['token'], ['a'])[0], 'queue_changed')
        self.assertEqual(j.claim_pending((*prefix, 'a'), batch['token'], ['a'])[0], 'queue_changed')
        self.assertEqual(j.status(prefix)['comments'][0][1], 'pending')
        self.assertFalse(j.end_batch(prefix, batch['token']))
        j.close()

    def test_two_processes_claim_only_once(self):
        CommentJournal(self.path, CUTOVER).close()
        gate = multiprocessing.Event()
        output = multiprocessing.Queue()
        processes = [multiprocessing.Process(target=race, args=(self.path, gate, output)) for _ in range(8)]
        for process in processes:
            process.start()
        gate.set()
        results = [output.get(timeout=15) for _ in processes]
        for process in processes:
            process.join(15)
            self.assertEqual(process.exitcode, 0)
        self.assertEqual(results.count('claimed'), 1)
        self.assertEqual(results.count('in_flight_or_unknown'), 7)


if __name__ == '__main__':
    unittest.main()
