from __future__ import annotations
import unittest

from checks.eleven_witness.standard import TABLE, compress, expand, implementations
from checks.eleven_witness.campaign import panels, setups, more, original, lookup
from discovery.record import load, encode
from deliberation.work import bodies


class Standards(unittest.TestCase):
    def test_exact_compression_and_contract(self):
        compressed = load(TABLE)
        mappings = expand(compressed)
        self.assertEqual(len(mappings), 1530)
        self.assertEqual(compress(dict(sorted(mappings.items()))), compressed)
        self.assertEqual(mappings[ord("ß")], list(map(ord, "ss")))
        self.assertEqual(mappings[ord("I")], [ord("i")])
        self.assertNotIn(ord("!"), mappings)
        impl = list(implementations())
        self.assertEqual(impl, bodies(dict(plan=dict(op="propose", bodies=impl))))
        self.assertEqual(len(set(impl)), 4)

    def test_separate_letter_groups(self):
        old = set("".join(x["s"] for x in original()))
        letters = [p["s"][1] for p in more()]
        self.assertEqual(len(set(letters) - old), 512)
        for index in range(0, 512, 16):
            self.assertEqual(
                sum(
                    len(c.upper()) > 1 or c.upper().lower() != c.lower()
                    for c in letters[index : index + 16]
                ),
                3,
            )

    def test_only_one_retained_query_scope(self):
        for key, base, _, evidence in setups():
            blocks = list(panels(base, evidence))
            self.assertEqual(len(blocks), 24)
            for _, _, task in blocks:
                self.assertEqual(task.public, base.public + tuple(evidence))
                self.assertEqual(len(task.offers), 16)
                reader = lookup(key, task)
                self.assertEqual(
                    reader(task.public[0]["input"]), (base.source, task.public[0]["output"])
                )
                with self.assertRaises(ValueError):
                    reader(more()[-1])
