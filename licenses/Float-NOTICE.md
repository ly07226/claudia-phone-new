# Float-derived prompt runtime

Source: https://github.com/cxk080/float-android111
Revision: 363630d47198a193e1ed03a5a1af6dfdd58aa70e
License: GNU Affero General Public License v3 (see Float-AGPL-3.0.txt).

The native prompt assembler, preset storage/defaults/types, macros, tags and time helpers in src/ derive from the corresponding upstream lib/ implementations. They have been modified to read Claudia's existing database types and return its existing request protocol directly. Android-only tools/media/skills and parallel business data adapters are not included. Application-specific heart voice, continuation and proactive operation instructions are editable preset entries.

This notice preserves source provenance and the upstream license; it does not claim authorship of upstream code or change the license of unrelated files. The modified source is available in this repository. No production release is performed by this change.
