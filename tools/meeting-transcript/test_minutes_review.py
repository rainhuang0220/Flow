"""Guard the labels shown above cited source rows, with no model dependency."""
import json
import subprocess
import unittest
from unittest.mock import patch

import local_notes
from select_minutes import review_draft


class DraftReview(unittest.TestCase):
    def test_preserve_open_questions_and_revisions_as_quotes(self):
        for source, draft in [
            ('我们考虑周五发版。周五能发版吗？', '周五可以发版。'),
            ('周五发版。', '周五不发版。'),
            ('我们计划周五发版。', '我们已于周五发版。'),
            ('计划周五发版。', '周五发版。'),
            ('考虑周五发版。', '周五发版。'),
            ('周五发版吗', '周五发版。'),
            ('等评审通过再发版。', '评审已通过。'),
            ('八万改成十二万。', '预算八万。'),
            ('周五发版。', '周五发版的计划已取消。'),
            ('假如周五发版，要提前测试。', '周五发版。'),
        ]:
            with self.subTest(source=source, draft=draft):
                self.assertIsNone(review_draft(draft, [dict(text=source)]))

    def test_keep_supported_draft(self):
        for source, draft in [
            ('发布前先完成回归测试。', '发布新版本之前要进行回归测试。'),
            ('我们计划周五发布新版。', '计划周五发布新版。'),
            ('预算已通过。', '预算已通过。'),
        ]:
            self.assertEqual(review_draft(draft, [dict(text=source)]), draft)

    def test_unselected_question_also_blocks_summary_but_retains_citations(self):
        rows = [dict(id='s1', kind='segment', text='周五发版。'),
                dict(id='s2', kind='segment', text='真的能按时发版吗？')]
        result = json.dumps(dict(selected=['s1'], draft='周五发版。'))
        with patch.object(local_notes, 'assemble', return_value=rows), patch.object(
                subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, result)):
            reply = local_notes.infer(b'fixture', dict(pcmSha256='fixture'), None, None, None)
        self.assertEqual(reply['rows'], rows)
        self.assertEqual(reply['highlights'], ['s1'])
        self.assertEqual(reply['summary'], 'extractive')
        self.assertNotIn('draft', reply)

    def test_late_changes_cannot_leave_an_earlier_quote_as_a_standalone_highlight(self):
        rows = [dict(id=f's{i}', kind='segment', text='讨论下一项') for i in range(14)]
        rows[11]['text'] = '预算暂定十二万。'
        rows[12]['text'] = '更正，预算是八万。'
        rows[13]['text'] = '负责人尚未指定，原方案作废。'
        result = json.dumps(dict(selected=['s11'], draft='预算为十二万。'))
        with patch.object(local_notes, 'assemble', return_value=rows), patch.object(
                subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, result)):
            reply = local_notes.infer(b'fixture', dict(pcmSha256='fixture'), None, None, None)
        self.assertEqual(reply['rows'], rows)
        self.assertEqual(reply['highlights'], [])
        self.assertEqual(reply['reviewIds'], ['s12', 's13'])
        self.assertNotIn('draft', reply)

    def test_cannot_shuffle_existing_facts_between_speakers_or_tasks(self):
        for a, b, invented in [
            ('小李负责回归。', '小王负责发布。', '小李负责发布。'),
            ('测试预算八万。', '采购预算十万。', '采购预算八万。'),
            ('周三上线。', '周五复盘。', '周五上线。'),
            ('采购申请已批准。', '预算提交审核。', '预算已批准。'),
            ('每月费用800元。', '押金500元。', '每月费用500元。'),
            ('小李负责回归。', '小王负责发布。', '小王负责回归，小李负责发布。'),
            ('这只是建议，小王负责发布。', '先讨论。', '小王负责发布。'),
        ]:
            with self.subTest(invented=invented):
                rows = [dict(text=a), dict(text=b)]
                self.assertIsNone(review_draft(invented, rows))
                self.assertEqual(review_draft(a, rows), a)
                self.assertEqual(review_draft(a + b, rows), a + b)
