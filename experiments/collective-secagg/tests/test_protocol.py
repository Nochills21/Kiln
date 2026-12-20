import unittest

import numpy as np

from kiln_secagg.protocol import (
    decode_aggregate_mean,
    expected_synthetic_counts,
    synthetic_outcome_vector,
)


class ProtocolContractTests(unittest.TestCase):
    def test_synthetic_vectors_are_one_hot_and_partitioned_deterministically(self):
        for partition_id in range(50):
            vector = synthetic_outcome_vector(partition_id)
            self.assertEqual(vector.shape, (4,))
            self.assertEqual(float(vector.sum()), 1.0)
            self.assertEqual(int(np.argmax(vector)), partition_id % 4)

    def test_known_aggregate_for_fifty_synthetic_clients(self):
        np.testing.assert_array_equal(
            expected_synthetic_counts(50),
            np.array([13, 13, 12, 12]),
        )

    def test_decode_only_accepts_finite_fixed_shape_aggregate(self):
        np.testing.assert_array_equal(
            decode_aggregate_mean(np.array([0.26, 0.26, 0.24, 0.24]), 50),
            np.array([13, 13, 12, 12]),
        )
        for invalid in (
            np.array([0.5, 0.5]),
            np.array([np.nan, 0.0, 0.0, 1.0]),
            np.array([0.0, 0.0, 0.0, 0.0]),
            np.array([2.0, -1.0, 0.0, 0.0]),
            np.array([0.245, 0.245, 0.245, 0.245]),
            np.array([0.255, 0.255, 0.255, 0.255]),
            ["not", "numeric", "values", "here"],
        ):
            with self.subTest(invalid=invalid):
                with self.assertRaises(ValueError):
                    decode_aggregate_mean(invalid, 50)

    def test_valid_integer_cohorts_round_trip_without_losing_participants(self):
        for cohort_size in range(1, 201):
            expected = expected_synthetic_counts(cohort_size)
            mean = expected.astype(np.float64) / cohort_size
            with self.subTest(cohort_size=cohort_size):
                np.testing.assert_array_equal(
                    decode_aggregate_mean(mean, cohort_size),
                    expected,
                )

    def test_invalid_partition_and_cohort_values_are_rejected(self):
        for value in (-1, True, "1"):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    synthetic_outcome_vector(value)
        for value in (0, -1, True, 50.0):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    expected_synthetic_counts(value)


if __name__ == "__main__":
    unittest.main()
