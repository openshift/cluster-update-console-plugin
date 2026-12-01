import {
  candidateRequestsFor,
  ruleSatisfiesRequest,
  rulesCoverRequests,
  extractOlmTargets,
  findSeedBindings,
  normalizeTargetNames,
  referencedRoleNames,
  unionRules,
  PolicyRule,
  RbacSubject,
  resolveReaderGrantStatus,
  PrecedenceInput,
} from '../utils/reader-rbac';

const broadRule = {
  apiGroups: ['olm.operatorframework.io'],
  resources: ['clusterextensions'],
  verbs: ['get', 'list', 'watch'],
};
const namedRule = {
  apiGroups: ['olm.operatorframework.io'],
  resources: ['clusterextensions'],
  verbs: ['get', 'watch'],
  resourceNames: ['my-extension'],
};
const wildcardRule = {
  apiGroups: ['*'],
  resources: ['*'],
  verbs: ['*'],
};

describe('candidateRequestsFor', () => {
  it('builds named get, name-filtered list, and name-filtered watch for the target', () => {
    expect(candidateRequestsFor('my-extension')).toEqual([
      { verb: 'get', resourceName: 'my-extension' },
      { verb: 'list', resourceName: 'my-extension' },
      { verb: 'watch', resourceName: 'my-extension' },
    ]);
  });
});

describe('ruleSatisfiesRequest', () => {
  it('an unrestricted read rule satisfies every candidate request', () => {
    candidateRequestsFor('my-extension').forEach((request) => {
      expect(ruleSatisfiesRequest(broadRule, request)).toBe(true);
    });
  });
  it('a name-restricted rule satisfies only requests for a covered target', () => {
    expect(ruleSatisfiesRequest(namedRule, { verb: 'get', resourceName: 'my-extension' })).toBe(
      true,
    );
    expect(ruleSatisfiesRequest(namedRule, { verb: 'watch', resourceName: 'my-extension' })).toBe(
      true,
    );
    expect(ruleSatisfiesRequest(namedRule, { verb: 'get', resourceName: 'other-extension' })).toBe(
      false,
    );
  });
  it('a name-restricted rule does not cover a different target even with all verbs', () => {
    const wrongTarget = { ...namedRule, verbs: ['get', 'list', 'watch'] };
    expect(
      ruleSatisfiesRequest(wrongTarget, { verb: 'get', resourceName: 'other-extension' }),
    ).toBe(false);
  });
  it('wildcards satisfy any request', () => {
    expect(ruleSatisfiesRequest(wildcardRule, { verb: 'get', resourceName: 'anything' })).toBe(
      true,
    );
  });
  it('rules for other API groups or resources never satisfy', () => {
    expect(
      ruleSatisfiesRequest(
        { ...broadRule, apiGroups: ['apps'] },
        { verb: 'get', resourceName: 'my-extension' },
      ),
    ).toBe(false);
    expect(
      ruleSatisfiesRequest(
        { ...broadRule, resources: ['deployments'] },
        { verb: 'get', resourceName: 'my-extension' },
      ),
    ).toBe(false);
  });
});

describe('rulesCoverRequests', () => {
  it('requires every request to be satisfied by some rule', () => {
    expect(rulesCoverRequests([namedRule], candidateRequestsFor('my-extension'))).toBe(false);
    expect(
      rulesCoverRequests(
        [namedRule, { ...broadRule, verbs: ['list'] }],
        candidateRequestsFor('my-extension'),
      ),
    ).toBe(true);
  });
});

const seedSubject: RbacSubject = {
  kind: 'ServiceAccount',
  name: 'lightspeed-agent',
  namespace: 'openshift-lightspeed',
};
const crb = (name: string, roleRefName: string, subjects: RbacSubject[]) => ({
  metadata: { name },
  roleRef: { kind: 'ClusterRole', name: roleRefName, apiGroup: 'rbac.authorization.k8s.io' },
  subjects,
});
const role = (name: string, rules: PolicyRule[]) => ({
  metadata: { name },
  rules,
});

describe('findSeedBindings', () => {
  it('selects only bindings naming the exact lightspeed-agent subject in the operator namespace', () => {
    const bindings = [
      crb('a', 'role-a', [seedSubject]),
      crb('b', 'role-b', [{ ...seedSubject, namespace: 'other-ns' }]),
      crb('c', 'role-c', [{ ...seedSubject, name: 'other-sa' }]),
      crb('d', 'role-d', [{ ...seedSubject, kind: 'User' }]),
    ];
    expect(findSeedBindings(bindings).map((b) => b.metadata?.name)).toEqual(['a']);
  });
  it('a dangling roleRef (role does not exist) is still a seed binding and contributes no rules', () => {
    const seeds = findSeedBindings([crb('a', 'missing-role', [seedSubject])]);
    expect(referencedRoleNames(seeds)).toEqual(['missing-role']);
    expect(unionRules([{ metadata: { name: 'missing-role' } }])).toEqual([]);
  });
});

describe('unionRules', () => {
  it('unions rules across all referenced roles (coverage may be split)', () => {
    const rules = unionRules([
      role('r1', [{ ...broadRule, verbs: ['get'] }]),
      role('r2', [{ ...broadRule, verbs: ['list', 'watch'] }]),
    ]);
    expect(rulesCoverRequests(rules, candidateRequestsFor('any'))).toBe(true);
  });
  it('reads rules materialized through aggregation — the .rules field is what counts', () => {
    const aggregated = {
      metadata: {
        name: 'cluster-reader',
        labels: { 'rbac.authorization.k8s.io/aggregate-to-view': 'true' },
      },
      rules: [broadRule],
    };
    expect(rulesCoverRequests(unionRules([aggregated]), candidateRequestsFor('any'))).toBe(true);
  });
});

describe('normalizeTargetNames', () => {
  it('dedupes, sorts, and drops empties', () => {
    expect(normalizeTargetNames(['b', '', 'a', 'b'])).toEqual(['a', 'b']);
  });
});

describe('extractOlmTargets', () => {
  it('any clusterextensions rule (mutation or read) marks the option as touching OLMv1', () => {
    const result = extractOlmTargets({
      clusterScoped: [
        {
          apiGroups: ['olm.operatorframework.io'],
          resources: ['clusterextensions'],
          verbs: ['patch'],
          resourceNames: ['my-extension'],
          justification: '',
        },
      ],
      namespaceScoped: [],
    });
    expect(result).toEqual({ touchesOlmV1: true, targets: ['my-extension'] });
  });
  it('rules without resourceNames touch OLMv1 but yield no targets', () => {
    const result = extractOlmTargets({
      clusterScoped: [
        {
          apiGroups: ['olm.operatorframework.io'],
          resources: ['clusterextensions'],
          verbs: ['patch'],
          justification: '',
        },
      ],
      namespaceScoped: [],
    });
    expect(result).toEqual({ touchesOlmV1: true, targets: [] });
  });
  it('non-OLM rules leave the option untouched', () => {
    const result = extractOlmTargets({
      clusterScoped: [
        {
          apiGroups: ['config.openshift.io'],
          resources: ['clusterversions'],
          verbs: ['patch'],
          justification: '',
        },
      ],
      namespaceScoped: [],
    });
    expect(result).toEqual({ touchesOlmV1: false, targets: [] });
  });
});

const base: PrecedenceInput = {
  apiServed: true,
  topology: 'loaded',
  runTarget: 'local',
  touchesOlmV1: true,
  bindings: 'loaded',
  roles: 'loaded',
  coverage: false,
  tier2Enabled: true,
};

describe('resolveReaderGrantStatus', () => {
  it('notApplicable when the API is absent, the run targets a spoke, or the plan does not touch OLMv1', () => {
    expect(resolveReaderGrantStatus({ ...base, apiServed: false })).toBe('notApplicable');
    expect(resolveReaderGrantStatus({ ...base, runTarget: 'spoke' })).toBe('notApplicable');
    expect(resolveReaderGrantStatus({ ...base, touchesOlmV1: false })).toBe('notApplicable');
  });
  it('quiet while a required check is pending', () => {
    expect(resolveReaderGrantStatus({ ...base, topology: 'pending' })).toBe('quiet');
    expect(resolveReaderGrantStatus({ ...base, bindings: 'pending' })).toBe('quiet');
  });
  it('topology failure or unknown run target is unableToVerify, never found', () => {
    expect(resolveReaderGrantStatus({ ...base, topology: 'error' })).toBe('unableToVerify');
    expect(resolveReaderGrantStatus({ ...base, runTarget: 'unknown' })).toBe('unableToVerify');
  });
  it('found wins from positive evidence even while unrelated watches would be pending', () => {
    expect(resolveReaderGrantStatus({ ...base, coverage: true, roles: 'pending' })).toBe('found');
  });
  it('cached coverage never confirms found when a required RBAC list failed', () => {
    // Console keeps the previous list data when a refresh fails, so a watch
    // can report both covering data and an error. The error wins.
    expect(resolveReaderGrantStatus({ ...base, coverage: true, bindings: 'error' })).toBe(
      'unableToVerify',
    );
    expect(resolveReaderGrantStatus({ ...base, coverage: true, roles: 'error' })).toBe(
      'unableToVerify',
    );
  });
  it('unreadable or unresolved inputs with incomplete coverage are unableToVerify', () => {
    expect(resolveReaderGrantStatus({ ...base, bindings: 'error' })).toBe('unableToVerify');
    expect(resolveReaderGrantStatus({ ...base, roles: 'error' })).toBe('unableToVerify');
    expect(resolveReaderGrantStatus({ ...base, roles: 'pending' })).toBe('unableToVerify');
    expect(resolveReaderGrantStatus({ ...base, coverage: undefined })).toBe('unableToVerify');
  });
  it('missing requires complete inspection AND tier 2', () => {
    expect(resolveReaderGrantStatus({ ...base })).toBe('missing');
    expect(resolveReaderGrantStatus({ ...base, tier2Enabled: false })).toBe('unableToVerify');
  });
});
