"""Contract tests for deterministic synthetic dropout scenarios."""
import unittest

import numpy as np

from kiln_secagg.protocol import (
    DROPOUT_EXPECTATIONS,
    DROPOUT_STAGES,
    expected_synthetic_counts,
    synthetic_outcome_vector,
)


class DropoutContractTests(unittest.TestCase):
    def test_stage_names_match_the_four_protocol_phases(self) -> None:
        self.assertEqual(
            set(DROPOUT_STAGES),
            {"none", "setup", "share_keys", "collect_masked_vectors", "unmask"},
        )

    def test_stage_specific_recovery_policy_fails_closed(self) -> None:
        self.assertEqual(DROPOUT_EXPECTATIONS["setup"], "abort")
        self.assertEqual(DROPOUT_EXPECTATIONS["share_keys"], "abort")
        self.assertEqual(DROPOUT_EXPECTATIONS["collect_masked_vectors"], "aggregate")
        self.assertEqual(DROPOUT_EXPECTATIONS["unmask"], "aggregate")

    def test_pre_masked_vector_dropout_removes_that_synthetic_client(self) -> None:
        expected = expected_synthetic_counts(50, dropped_partition_ids=[0])
        self.assertTrue(np.array_equal(expected, np.array([12, 13, 12, 12])))

    def test_unmask_dropout_keeps_submitted_masked_vector_in_expected_cohort(self) -> None:
        # A client disappearing during unmask already submitted its masked vector.
        self.assertTrue(
            np.array_equal(expected_synthetic_counts(50), np.array([13, 13, 12, 12]))
        )
        self.assertEqual(int(synthetic_outcome_vector(0).sum()), 1)

    def test_duplicate_or_out_of_range_dropped_ids_are_rejected(self) -> None:
        with self.assertRaises(ValueError):
            expected_synthetic_counts(50, dropped_partition_ids=[0, 0])
        with self.assertRaises(ValueError):
            expected_synthetic_counts(50, dropped_partition_ids=[50])


if __name__ == "__main__":
    unittest.main()
