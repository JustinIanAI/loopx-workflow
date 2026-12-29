'use strict';
/**
 * Story-S2 (thin-shell-capability-adapter / AC-S2-1..AC-S2-3):
 * Full 14-row A1 resolution matrix (§7.0), wf_polyfill_manifest_v0 validator (§7.2),
 * unique effective switch rule (§7.2), retire_when evaluator (§7.3),
 * cache fingerprint invalidation, and LoopxAdapter catalog discovery.
 */
const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  MANIFEST_SCHEMA,
  RETIRE_WHEN_SCHEMA,
  validatePolyfillManifest,
  resolveEffectiveSwitch,
  resolveCapability,
  buildCacheKey,
  evaluateRetireWhen,
} = require('../../../../lib/negotiation');
const { createLoopxAdapter } = require('../../../../lib/adapters/loopx');
const { createFakeBin } = require('../../helpers/fake-adapters');

const temps = [];
after(() => {
  for (const dir of temps) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

function confirmedManifest(patch = {}) {
  const switchDef = patch.switch || { kind: 'env', name: 'LOOPX_POLYFILL_DEMO', default: 'enabled' };
  const enabledByDefault = Object.prototype.hasOwnProperty.call(patch, 'enabled_by_default')
    ? patch.enabled_by_default
    : switchDef.default === 'enabled';
  return {
    schema_version: MANIFEST_SCHEMA,
    id: 'demo-cap',
    target_native: {
      capability_id: 'demo-native-cap',
      protocols: [{ id: 'demo_proto_v1', schema_version: 'demo_proto_v1' }],
      status_floor: 'active-preview',
      must_be_declared: true,
      ...(patch.target_native || {}),
    },
    enabled_by_default: enabledByDefault,
    switch: switchDef,
    impl: { entry: 'lib/polyfills/demo-cap/index.js', owned_paths: ['lib/polyfills/demo-cap/**'] },
    parity_suite: 'tests/unit/polyfills/demo-cap-parity.test.js',
    replay_fixtures: ['tests/fixtures/polyfills/demo-cap/'],
    retire_when: {
      schema_version: RETIRE_WHEN_SCHEMA,
      all: [
        { type: 'native_capability', capability_id: 'demo-native-cap', status_floor: 'active-preview', provider_ready: true, declared: true },
        { type: 'native_protocol', capability_id: 'demo-native-cap', protocol: 'demo_proto_v1', declared: true, probe_pass: true },
        { type: 'parity_suite', suite: 'tests/unit/polyfills/demo-cap-parity.test.js', status: 'pass' },
        { type: 'replay_fixtures', fixtures: ['tests/fixtures/polyfills/demo-cap/'], regressions: 0 },
        { type: 'resolver_ci', resolver: 'negotiation', command: 'doctor --format json', field: 'retire_ready', equals: true },
      ],
    },
    ...(patch.extra || {}),
  };
}

function unconfirmedManifest(patch = {}) {
  const m = confirmedManifest(patch);
  m.target_native = {
    capability_id: null,
    protocols: [],
    status_floor: (patch.target_native && patch.target_native.status_floor) || 'active-preview',
    must_be_declared: true,
  };
  return m;
}

describe('S2 §7.2: wf_polyfill_manifest_v0 validator', () => {
  test('accepts canonical confirmed manifest and unique unconfirmed null shape', () => {
    const ok1 = validatePolyfillManifest(confirmedManifest());
    assert.strictEqual(ok1.ok, true, ok1.errors.join('; '));
    assert.strictEqual(ok1.unconfirmed_target, false);

    const ok2 = validatePolyfillManifest(unconfirmedManifest());
    assert.strictEqual(ok2.ok, true, ok2.errors.join('; '));
    assert.strictEqual(ok2.unconfirmed_target, true);
  });

  test('rejects invalid status_floor, malformed null shapes, empty IDs, and switch mismatch', () => {
    assert.strictEqual(validatePolyfillManifest(confirmedManifest({ target_native: { status_floor: 'beta' } })).ok, false);
    assert.strictEqual(validatePolyfillManifest(confirmedManifest({ target_native: { capability_id: '' } })).ok, false);
    assert.strictEqual(validatePolyfillManifest(confirmedManifest({ target_native: { capability_id: '<native-capability-id-from-catalog>' } })).ok, false);
    assert.strictEqual(validatePolyfillManifest(confirmedManifest({ target_native: { capability_id: 'fake-id' } }), { knownCapabilityIds: ['real-id'] }).ok, false);
    assert.strictEqual(validatePolyfillManifest(confirmedManifest({ target_native: { capability_id: null, protocols: [{ id: 'x', schema_version: '' }], must_be_declared: true } })).ok, false);
    assert.strictEqual(validatePolyfillManifest(confirmedManifest({ target_native: { capability_id: null, protocols: [], must_be_declared: false } })).ok, false);
    assert.strictEqual(validatePolyfillManifest(confirmedManifest({ switch: { kind: 'env', name: 'X', default: 'enabled' }, enabled_by_default: false })).ok, false);
    assert.strictEqual(validatePolyfillManifest(confirmedManifest({ switch: { kind: 'env', name: 'X', default: 'disabled' }, enabled_by_default: true })).ok, false);
    assert.strictEqual(validatePolyfillManifest(confirmedManifest({ enabled_by_default: 'true' })).ok, false);
  });
});

describe('S2 §7.2: unique effective switch precedence', () => {
  test('explicit override always takes precedence over switch.default and enabled_by_default', () => {
    const mEnabled = confirmedManifest({ switch: { kind: 'env', name: 'SW', default: 'enabled' } });
    assert.strictEqual(resolveEffectiveSwitch(mEnabled, {}).enabled, true);
    assert.strictEqual(resolveEffectiveSwitch(mEnabled, { SW: 'false' }).enabled, false);
    assert.strictEqual(resolveEffectiveSwitch(mEnabled, { SW: 'disabled' }).enabled, false);

    const mDisabled = confirmedManifest({ switch: { kind: 'env', name: 'SW', default: 'disabled' } });
    assert.strictEqual(resolveEffectiveSwitch(mDisabled, {}).enabled, false);
    assert.strictEqual(resolveEffectiveSwitch(mDisabled, { SW: 'true' }).enabled, true);
    assert.strictEqual(resolveEffectiveSwitch(mDisabled, { SW: 'enabled' }).enabled, true);

    const bad = resolveEffectiveSwitch(mEnabled, { SW: 'maybe' });
    assert.strictEqual(bad.valid, false);
    assert.strictEqual(bad.enabled, false);

    // Explicit empty string or null MUST fail closed rather than falling back to default
    const badEmpty = resolveEffectiveSwitch(mEnabled, { SW: '' });
    assert.strictEqual(badEmpty.valid, false);
    assert.strictEqual(badEmpty.enabled, false);
    const badNull = resolveEffectiveSwitch(mEnabled, { SW: null });
    assert.strictEqual(badNull.valid, false);
    assert.strictEqual(badNull.enabled, false);
  });
});

describe('S2 §7.0: authoritative 14-row A1 resolution table', () => {
  test('Rows 1-7: catalog available with declared capability', () => {
    // Row 1: experimental floor + experimental status + explicit enable + ready + probe pass -> native (even with switch enabled)
    const mExp = confirmedManifest({ target_native: { status_floor: 'experimental' } });
    const r1 = resolveCapability(mExp, {
      catalogAvailable: true,
      catalogEntry: { id: 'demo-native-cap', status: 'experimental', default_enabled: false, provider_state: { ready: true } },
      explicitEnableEvidence: true,
      protocolDeclared: 'declared',
      probeStatus: 'pass',
      localSelfCheck: 'pass',
    });
    assert.strictEqual(r1.decision, 'native');
    assert.strictEqual(r1.allow_native_delegation, true);
    // Omitted protocolDeclared when must_be_declared=true must block
    const r1Unk = resolveCapability(mExp, {
      catalogAvailable: true,
      catalogEntry: { id: 'demo-native-cap', status: 'experimental', default_enabled: false, provider_state: { ready: true } },
      explicitEnableEvidence: true,
      probeStatus: 'pass',
      localSelfCheck: 'pass',
    });
    assert.strictEqual(r1Unk.decision, 'blocked');
    assert.strictEqual(r1Unk.reason, 'protocol_declaration_unknown');
    // Unrecognized capability_id via knownCapabilityIds is rejected before native delegation
    const r1Fake = resolveCapability(mExp, {
      knownCapabilityIds: ['other-real-cap'],
      catalogAvailable: false,
      probeStatus: 'pass',
      localSelfCheck: 'pass',
    });
    assert.strictEqual(r1Fake.decision, 'blocked');
    assert.strictEqual(r1Fake.row, 'manifest_invalid');

    // Row 2: probe incompatible -> blocked (never polyfill)
    const r2 = resolveCapability(confirmedManifest(), {
      catalogAvailable: true,
      catalogEntry: { id: 'demo-native-cap', status: 'active-preview', default_enabled: true, provider_state: { ready: true } },
      probeStatus: 'incompatible',
      localSelfCheck: 'pass',
    });
    assert.strictEqual(r2.decision, 'blocked');
    assert.strictEqual(r2.row, 'catalog_probe_incompatible');

    // Row 3: default_enabled false or omitted (even with provider_state.enabled=true) without explicit enable -> blocked
    const r3 = resolveCapability(confirmedManifest(), {
      catalogAvailable: true,
      catalogEntry: { id: 'demo-native-cap', status: 'active-preview', default_enabled: false, provider_state: { ready: true } },
      explicitEnableEvidence: false,
      probeStatus: 'pass',
      localSelfCheck: 'pass',
    });
    assert.strictEqual(r3.decision, 'blocked');
    assert.strictEqual(r3.reason, 'not_enabled');
    const r3Unknown = resolveCapability(confirmedManifest(), {
      catalogAvailable: true,
      catalogEntry: { id: 'demo-native-cap', status: 'active-preview', provider_state: { enabled: true, ready: true } },
      explicitEnableEvidence: false,
      probeStatus: 'pass',
      localSelfCheck: 'pass',
    });
    assert.strictEqual(r3Unknown.decision, 'blocked');
    assert.strictEqual(r3Unknown.reason, 'not_enabled');

    // Row 4: provider_state.ready false -> blocked (never polyfill)
    const r4 = resolveCapability(confirmedManifest(), {
      catalogAvailable: true,
      catalogEntry: { id: 'demo-native-cap', status: 'active-preview', default_enabled: true, provider_state: { ready: false } },
      probeStatus: 'pass',
      localSelfCheck: 'pass',
    });
    assert.strictEqual(r4.decision, 'blocked');
    assert.strictEqual(r4.reason, 'provider_not_ready');

    // Row 5: below explicit status_floor -> blocked
    const r5 = resolveCapability(confirmedManifest({ target_native: { status_floor: 'active-preview' } }), {
      catalogAvailable: true,
      catalogEntry: { id: 'demo-native-cap', status: 'compatibility-facade', default_enabled: true, provider_state: { ready: true } },
      probeStatus: 'pass',
      localSelfCheck: 'pass',
    });
    assert.strictEqual(r5.decision, 'blocked');
    assert.strictEqual(r5.reason, 'below_status_floor');

    // Row 6: status outside enum -> blocked
    const r6 = resolveCapability(confirmedManifest(), {
      catalogAvailable: true,
      catalogEntry: { id: 'demo-native-cap', status: 'alpha-unknown', default_enabled: true, provider_state: { ready: true } },
      probeStatus: 'pass',
      localSelfCheck: 'pass',
    });
    assert.strictEqual(r6.decision, 'blocked');
    assert.strictEqual(r6.reason, 'status_unknown');

    // Row 7: invalid manifest status_floor -> blocked
    const r7 = resolveCapability(confirmedManifest({ target_native: { status_floor: 'invalid' } }), {
      catalogAvailable: true,
      probeStatus: 'pass',
      localSelfCheck: 'pass',
    });
    assert.strictEqual(r7.decision, 'blocked');
    assert.strictEqual(r7.row, 'manifest_invalid');
  });

  test('Row 8: unconfirmed target cross-product of switch × override × self-check × required', () => {
    for (const def of ['enabled', 'disabled']) {
      for (const override of [undefined, 'true', 'false']) {
        for (const selfCheck of ['pass', 'fail', 'unknown']) {
          for (const required of [true, false]) {
            const m = unconfirmedManifest({ switch: { kind: 'env', name: 'SW_U', default: def } });
            const r = resolveCapability(m, {
              catalogAvailable: true,
              catalogEntry: null,
              localSelfCheck: selfCheck,
              required,
              switchOverrides: override === undefined ? {} : { SW_U: override },
            });
            const swOn = override === 'true' || (override === undefined && def === 'enabled');
            assert.strictEqual(r.target_native_unconfirmed, true);
            assert.strictEqual(r.allow_native_delegation, false);
            assert.strictEqual(r.retire_ready, false);
            assert.strictEqual(r.row, 'unconfirmed_target');
            if (swOn && selfCheck === 'pass') {
              assert.strictEqual(r.decision, 'polyfill');
            } else {
              assert.strictEqual(r.decision, required ? 'blocked' : 'warn');
            }
          }
        }
      }
    }
  });

  test('Rows 9-10: protocol not_declared and catalog missing obey effective switch', () => {
    const m = confirmedManifest({ switch: { kind: 'env', name: 'SW_A', default: 'enabled' } });
    const entry = { id: 'demo-native-cap', status: 'active-preview', default_enabled: true, provider_state: { ready: true } };

    assert.strictEqual(resolveCapability(m, { catalogAvailable: true, catalogEntry: entry, protocolDeclared: 'not_declared', localSelfCheck: 'pass' }).decision, 'polyfill');
    assert.strictEqual(resolveCapability(m, { catalogAvailable: true, catalogEntry: entry, protocolDeclared: 'not_declared', localSelfCheck: 'pass', switchOverrides: { SW_A: 'disabled' } }).decision, 'blocked');
    assert.strictEqual(resolveCapability(m, { catalogAvailable: true, catalogEntry: entry, protocolDeclared: 'unknown', probeStatus: 'pass', localSelfCheck: 'pass' }).decision, 'blocked');
    assert.strictEqual(resolveCapability(m, { catalogAvailable: true, catalogEntry: null, localSelfCheck: 'pass' }).decision, 'polyfill');
    assert.strictEqual(resolveCapability(m, { catalogAvailable: true, catalogEntry: null, localSelfCheck: 'pass', required: false, switchOverrides: { SW_A: 'false' } }).decision, 'warn');
  });

  test('Rows 11-14: catalog unavailable (legacy 2.3.0 / read error / unknown schema)', () => {
    const m = confirmedManifest();
    assert.strictEqual(resolveCapability(m, { catalogAvailable: false, probeStatus: 'pass', localSelfCheck: 'pass' }).decision, 'native');
    assert.strictEqual(resolveCapability(m, { catalogAvailable: false, probeStatus: 'incompatible', localSelfCheck: 'pass' }).decision, 'blocked');
    assert.strictEqual(resolveCapability(m, { catalogAvailable: false, probeStatus: 'missing', localSelfCheck: 'pass' }).decision, 'polyfill');
    assert.strictEqual(resolveCapability(m, { catalogAvailable: false, probeStatus: 'unknown', localSelfCheck: 'pass' }).decision, 'blocked');
  });
});

describe('S2 §7.3 & cache fingerprint & LoopxAdapter catalog', () => {
  test('evaluateRetireWhen enforces empty all, unconfirmed target, and digest freshness', () => {
    const empty = confirmedManifest();
    empty.retire_when.all = [];
    assert.strictEqual(evaluateRetireWhen(empty, {}).retire_ready, false);

    assert.strictEqual(evaluateRetireWhen(unconfirmedManifest(), {}).retire_ready, false);

    const baseSha = 'a'.repeat(40);
    const digests = { baseline_revision: baseSha, manifest_digest: 'aaa', fixtures_digest: 'bbb', protocol_fingerprint: 'ccc' };
    const ctxOk = {
      catalogAvailable: true,
      catalogEntry: { id: 'demo-native-cap', status: 'active-preview', default_enabled: true, provider_state: { ready: true } },
      declaredProtocols: { demo_proto_v1: { declared: true, probe_pass: true } },
      receipt: {
        baseline_revision: baseSha,
        manifest_digest: 'aaa',
        fixtures_digest: 'bbb',
        protocol_fingerprint: 'ccc',
        parity: { status: 'pass' },
        replay: { regressions: 0 },
      },
      baselineVerification: { baseline_revision: baseSha, strict_ancestor: true, digests_recomputed: true },
      expectedDigests: digests,
    };
    assert.strictEqual(evaluateRetireWhen(confirmedManifest(), ctxOk).retire_ready, true);
    assert.strictEqual(evaluateRetireWhen(confirmedManifest(), { ...ctxOk, expectedDigests: { ...digests, fixtures_digest: 'drift' } }).retire_ready, false);
    // Missing or mismatched independent baselineVerification must fail closed (never trust receipt self-claim)
    assert.strictEqual(evaluateRetireWhen(confirmedManifest(), { ...ctxOk, baselineVerification: null }).retire_ready, false);
    assert.strictEqual(evaluateRetireWhen(confirmedManifest(), { ...ctxOk, receipt: { ...ctxOk.receipt, baseline_revision: '0'.repeat(40), baseline_verified: true } }).retire_ready, false);
    assert.strictEqual(evaluateRetireWhen(confirmedManifest(), { ...ctxOk, expectedDigests: { manifest_digest: 'aaa', fixtures_digest: 'bbb', protocol_fingerprint: 'ccc' } }).retire_ready, false);
    // resolver_ci alone must never self-certify retirement
    const ciOnly = confirmedManifest();
    ciOnly.retire_when.all = [{ type: 'resolver_ci', resolver: 'negotiation', command: 'doctor --format json', field: 'retire_ready', equals: true }];
    assert.strictEqual(evaluateRetireWhen(ciOnly, {}).retire_ready, false);
  });

  test('buildCacheKey invalidates on every input dimension', () => {
    const base = { loopxBin: '/usr/bin/loopx', loopxVersion: '2.4.4', catalogDigest: 'cat1', protocolSchemas: ['v0'], probeVersion: '1' };
    const k0 = buildCacheKey(base);
    assert.notStrictEqual(k0, buildCacheKey({ ...base, loopxBin: '/opt/loopx' }));
    assert.notStrictEqual(k0, buildCacheKey({ ...base, loopxVersion: '2.5.0' }));
    assert.notStrictEqual(k0, buildCacheKey({ ...base, catalogDigest: 'cat2' }));
    assert.notStrictEqual(k0, buildCacheKey({ ...base, protocolSchemas: ['v1'] }));
    assert.notStrictEqual(k0, buildCacheKey({ ...base, probeVersion: '2' }));
  });

  test('LoopxAdapter.listCapabilities and showCapability validate schema whitelist', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's2-adapter-'));
    temps.push(dir);
    const bin = createFakeBin(dir, 'loopx', `
if [[ "$1" == "capability" && "$2" == "list" ]]; then
  echo '{"ok":true,"schema_version":"loopx_capability_catalog_v0","capabilities":[{"id":"demo","status":"active-preview","provider_state":{"ready":true}}]}'
  exit 0
fi
if [[ "$1" == "capability" && "$2" == "show" ]]; then
  echo '{"ok":true,"schema_version":"loopx_capability_detail_v0","capability":{"id":"demo","status":"active-preview"}}'
  exit 0
fi
exit 1
`);
    const adapter = createLoopxAdapter({ cwd: dir, env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` }, bin });
    const list = adapter.listCapabilities();
    assert.strictEqual(list.available, true);
    assert.strictEqual(list.payload.capabilities.length, 1);
    const show = adapter.showCapability('demo');
    assert.strictEqual(show.available, true);
    assert.strictEqual(show.payload.capability.id, 'demo');

    const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 's2-adapter-bad-'));
    temps.push(badDir);
    const badBin = createFakeBin(badDir, 'loopx', 'echo \'{"ok":true,"schema_version":"unknown_v99","capabilities":[]}\'\n');
    const badAdapter = createLoopxAdapter({ cwd: badDir, env: { ...process.env, PATH: `${badDir}:/usr/bin:/bin` }, bin: badBin });
    const badList = badAdapter.listCapabilities();
    assert.strictEqual(badList.available, false);
    assert.strictEqual(badList.reason, 'schema_invalid');
  });
});
