// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Simulation model resolution (counterpart SIM_MODEL::ReadTypeFromFields /
 * InferSimModel and SIM_LIB_MGR::CreateModel): the diagnostics ERC's
 * TestSimModelIssues turns into markers.
 */
import { describe, expect, it } from 'vitest';
import { parse } from '@vyzorix/sexpr/index.js';
import { readSchematic } from '@vyzorix/eeschema';
import {
  findSpiceModel,
  readTypeFromFields,
  simModelTypeIssue,
} from '@vyzorix/eeschema/sim/sim_model.js';

/** A two-pin symbol with the given fields. */
const symbolWith = (fields: string, ref = 'R1') => {
  const doc = readSchematic(
    parse(`(kicad_sch (version 20230121) (generator eeschema)
      (lib_symbols
        (symbol "T:TWO" (property "Reference" "R" (at 0 0 0)) (property "Value" "TWO" (at 0 0 0))
          (symbol "TWO_1_1"
            (pin passive line (at 0 0 0) (length 2.54)
              (name "A" (effects (font (size 1.27 1.27))))
              (number "1" (effects (font (size 1.27 1.27)))))
            (pin passive line (at 0 -2.54 0) (length 2.54)
              (name "B" (effects (font (size 1.27 1.27))))
              (number "2" (effects (font (size 1.27 1.27))))))))
      (symbol (lib_id "T:TWO") (at 10 10 0) (unit 1)
        (property "Reference" "${ref}" (at 10 10 0))
        ${fields}
        (uuid "s1")))`),
  );
  const sym = doc.symbols[0]!;
  const lib = doc.libSymbols[0]!;
  return {
    fields: new Map(sym.fields.map((f) => [f.key, f.value])),
    pins: lib.units.reduce((n, u) => n + u.pins.length, 0),
  };
};

describe('readTypeFromFields', () => {
  it('resolves a device/type pair that names a TYPE', () => {
    expect(readTypeFromFields('R', '').found).toBe(true);
    expect(readTypeFromFields('NPN', 'GUMMELPOON').found).toBe(true);
    expect(readTypeFromFields('V', 'SIN').found).toBe(true);
  });

  it('is silent when Sim.Type is empty (TYPE::NONE)', () => {
    expect(readTypeFromFields('', '').found).toBe(true);
    expect(readTypeFromFields('NOSUCH', '').found).toBe(true);
  });

  it('fails on a type no device provides', () => {
    expect(readTypeFromFields('R', 'SIN').found).toBe(false);
    expect(readTypeFromFields('', 'GUMMELPOON').found).toBe(false);
  });
});

describe('simModelTypeIssue', () => {
  it('says nothing about a plain RLC symbol (InferSimModel covers it)', () => {
    const { fields, pins } = symbolWith('(property "Value" "10k" (at 10 10 0))');
    expect(simModelTypeIssue(fields, pins)).toBeNull();
  });

  it('says nothing about a behavioural RLC value either', () => {
    const { fields, pins } = symbolWith('(property "Value" "V(1)*2" (at 10 10 0))');
    expect(simModelTypeIssue(fields, pins)).toBeNull();
  });

  it('reports a Sim.Type that no device provides', () => {
    const { fields, pins } = symbolWith(
      `(property "Value" "10k" (at 10 10 0))
       (property "Sim.Device" "R" (at 10 10 0))
       (property "Sim.Type" "SIN" (at 10 10 0))`,
      'U1',
    );
    // kicad-cli's message for the same fields (erc_cases/sim_models U1): CreateModel copies the
    // Reference as a USER field, so ReadTypeFromFields never finds one to name.
    expect(simModelTypeIssue(fields, pins)).toEqual({
      message: 'No simulation model definition found.',
    });
  });
});

describe('findSpiceModel', () => {
  it('finds .model and .subckt definitions, ignoring continuations', () => {
    const text = [
      '* a comment',
      '.SUBCKT LM358 1 2 3',
      '+ params: x=1',
      '.ends',
      '.model Q2N2222 NPN',
    ].join('\n');
    expect(findSpiceModel(text, 'LM358')).toBe(true);
    expect(findSpiceModel(text, 'q2n2222')).toBe(true);
    expect(findSpiceModel(text, 'params:')).toBe(false);
  });
});
