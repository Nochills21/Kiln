# Signed implication reasoning

Kiln's deterministic premise solver accepts explicit `Premises:` / `Question:` prompts. This change makes conditional premises preserve whether either side is negated.

For a premise such as `If A then not B`, the solver records the signed literals rather than flattening both sides to positive propositions. It can therefore apply:

- Modus ponens to a positive or negative antecedent.
- Contraposition when the consequent literal is known to be false.
- Contradiction detection when derived and stated facts disagree.
- Bounded repeated propagation so premise order does not determine whether a chain is discovered.

The inference loop is bounded by the existing eight-pass ceiling and the parser remains restricted to short, explicit premise sets. It does not attempt general natural-language theorem proving. Unsupported or ambiguous premise forms continue to return no deterministic answer.

The regression suite covers signed antecedents, signed consequents, reverse-ordered implication chains and contradictions. These tests verify the implemented fragment, not arbitrary logical reasoning.
