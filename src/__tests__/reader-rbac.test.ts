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
  ClusterRoleLike,
  ClusterRoleBindingLike,
  buildReaderClusterRole,
  buildReaderClusterRoleBinding,
  findAggregateSelectorConflicts,
  grantNameFor,
  isExactGrantMatch,
  labelSelectorMatches,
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

describe('grantNameFor', () => {
  it('is deterministic and stable under target reordering', () => {
    expect(grantNameFor(['a', 'b'])).toBe(grantNameFor(['b', 'a']));
  });
  it('distinct target sets get distinct names (grant A then grant B coexist)', () => {
    expect(grantNameFor(['a'])).not.toBe(grantNameFor(['b']));
  });
  it('stays within the 63-character DNS limit', () => {
    const many = Array.from({ length: 20 }, (_, i) => `extension-${i}`);
    expect(grantNameFor(many).length).toBeLessThanOrEqual(63);
  });
});

describe('manifest builders', () => {
  it('builds a non-aggregated, target-scoped ClusterRole', () => {
    const role = buildReaderClusterRole(['my-extension']);
    expect(role.kind).toBe('ClusterRole');
    expect(role.apiVersion).toBe('rbac.authorization.k8s.io/v1');
    expect(role.metadata.name).toBe(grantNameFor(['my-extension']));
    expect(role.rules).toEqual([
      {
        apiGroups: ['olm.operatorframework.io'],
        resources: ['clusterextensions'],
        verbs: ['get', 'list', 'watch'],
        resourceNames: ['my-extension'],
      },
    ]);
  });
  it('builds a ClusterRoleBinding referencing the role and the seed subject', () => {
    const binding = buildReaderClusterRoleBinding(['my-extension']);
    expect(binding.kind).toBe('ClusterRoleBinding');
    expect(binding.roleRef).toEqual({
      apiGroup: 'rbac.authorization.k8s.io',
      kind: 'ClusterRole',
      name: grantNameFor(['my-extension']),
    });
    expect(binding.subjects).toEqual([
      { kind: 'ServiceAccount', name: 'lightspeed-agent', namespace: 'openshift-lightspeed' },
    ]);
  });
});

describe('isExactGrantMatch', () => {
  it('matches a role with identical rules and no aggregation', () => {
    const role = { ...buildReaderClusterRole(['my-extension']) } as unknown as ClusterRoleLike;
    expect(isExactGrantMatch(role, ['my-extension'])).toBe(true);
  });
  it('rejects a role whose spec carries aggregationRule (controller-managed rules are unstable)', () => {
    const role = {
      ...buildReaderClusterRole(['my-extension']),
      aggregationRule: { clusterRoleSelectors: [{ matchLabels: { x: 'y' } }] },
    } as unknown as ClusterRoleLike;
    expect(isExactGrantMatch(role, ['my-extension'])).toBe(false);
  });
  it('rejects a role with aggregate-to-* labels (blast radius)', () => {
    const role = {
      ...buildReaderClusterRole(['my-extension']),
      metadata: {
        name: grantNameFor(['my-extension']),
        labels: { 'rbac.authorization.k8s.io/aggregate-to-view': 'true' },
      },
    } as unknown as ClusterRoleLike;
    expect(isExactGrantMatch(role, ['my-extension'])).toBe(false);
  });
  it('rejects different rules', () => {
    const role = {
      ...buildReaderClusterRole(['my-extension']),
      rules: [
        {
          apiGroups: ['olm.operatorframework.io'],
          resources: ['clusterextensions'],
          verbs: ['get'],
        },
      ],
    } as unknown as ClusterRoleLike;
    expect(isExactGrantMatch(role, ['my-extension'])).toBe(false);
  });
});

describe('labelSelectorMatches', () => {
  const labels = { 'app.kubernetes.io/managed-by': 'cluster-update-console-plugin' };
  it('matches on matchLabels and matchExpressions', () => {
    expect(labelSelectorMatches({ matchLabels: labels }, labels)).toBe(true);
    expect(labelSelectorMatches({ matchLabels: { other: 'x' } }, labels)).toBe(false);
    expect(
      labelSelectorMatches(
        {
          matchExpressions: [
            {
              key: 'app.kubernetes.io/managed-by',
              operator: 'In',
              values: ['cluster-update-console-plugin'],
            },
          ],
        },
        labels,
      ),
    ).toBe(true);
    expect(
      labelSelectorMatches({ matchExpressions: [{ key: 'missing', operator: 'Exists' }] }, labels),
    ).toBe(false);
  });
});

describe('findAggregateSelectorConflicts', () => {
  it('flags existing roles whose aggregation selectors would pick up the proposed role', () => {
    const proposedLabels = buildReaderClusterRole(['t']).metadata.labels ?? {};
    const conflicting: ClusterRoleLike = {
      metadata: { name: 'custom-aggregate' },
      aggregationRule: { clusterRoleSelectors: [{ matchLabels: proposedLabels }] },
      rules: [],
    };
    const innocent: ClusterRoleLike = {
      metadata: { name: 'view' },
      aggregationRule: {
        clusterRoleSelectors: [
          { matchLabels: { 'rbac.authorization.k8s.io/aggregate-to-view': 'true' } },
        ],
      },
      rules: [],
    };
    expect(findAggregateSelectorConflicts([conflicting, innocent], proposedLabels)).toEqual([
      'custom-aggregate',
    ]);
  });
});

import { resolveReaderGrantStatus, PrecedenceInput } from '../utils/reader-rbac';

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

import {
  reviewPreCheck,
  step2State,
  validateBindingSubmission,
  validateRoleSubmission,
} from '../utils/reader-rbac';

const preCheckArgs = {
  targets: ['my-extension'],
  planStatus: 'missing' as const,
  runTarget: 'local' as const,
  checksReadable: true,
  existingRole: undefined,
  existingBindings: [] as ClusterRoleBindingLike[],
  clusterRoleBindingsReferencingRole: [] as ClusterRoleBindingLike[],
  roleBindingsReferencingRole: [] as { name?: string; namespace?: string }[],
  allRoles: [] as ClusterRoleLike[],
};

describe('reviewPreCheck', () => {
  it('offers step 1 on a clean slate', () => {
    expect(reviewPreCheck(preCheckArgs)).toEqual({
      outcome: 'offer',
      conflicts: [],
      reused: false,
    });
  });
  it('withdraws when coverage appears or the status is no longer missing', () => {
    expect(reviewPreCheck({ ...preCheckArgs, planStatus: 'found' }).outcome).toBe('withdraw');
    expect(reviewPreCheck({ ...preCheckArgs, planStatus: 'unableToVerify' }).outcome).toBe(
      'withdraw',
    );
  });
  it('withdraws for non-local runs', () => {
    expect(reviewPreCheck({ ...preCheckArgs, runTarget: 'spoke' }).outcome).toBe('withdraw');
  });
  it('falls back to manual guidance when checks cannot be completed', () => {
    expect(reviewPreCheck({ ...preCheckArgs, checksReadable: false }).outcome).toBe(
      'manual-guidance',
    );
  });
  it('resumes (skips step 1) on an exact match with no unexpected references', () => {
    const existingRole = buildReaderClusterRole(['my-extension']) as unknown as ClusterRoleLike;
    expect(reviewPreCheck({ ...preCheckArgs, existingRole })).toEqual({
      outcome: 'resume',
      conflicts: [],
      reused: true,
    });
  });
  it('conflicts on a same-name role with different content', () => {
    const existingRole = {
      ...buildReaderClusterRole(['my-extension']),
      rules: [
        {
          apiGroups: ['olm.operatorframework.io'],
          resources: ['clusterextensions'],
          verbs: ['get'],
        },
      ],
    } as unknown as ClusterRoleLike;
    expect(reviewPreCheck({ ...preCheckArgs, existingRole }).outcome).toBe('conflict');
  });
  it('conflicts on a dangling ClusterRoleBinding with the proposed name (creating the role would activate it)', () => {
    expect(
      reviewPreCheck({
        ...preCheckArgs,
        existingBindings: [crb(grantNameFor(['my-extension']), 'some-role', [seedSubject])],
      }).outcome,
    ).toBe('conflict');
  });
  it('conflicts on a namespaced RoleBinding referencing the proposed role name', () => {
    expect(
      reviewPreCheck({
        ...preCheckArgs,
        roleBindingsReferencingRole: [{ name: 'rb', namespace: 'ns' }],
      }).outcome,
    ).toBe('conflict');
  });
  it('conflicts when an existing aggregation selector would pick up the proposed role', () => {
    const proposedLabels = buildReaderClusterRole(['my-extension']).metadata.labels ?? {};
    expect(
      reviewPreCheck({
        ...preCheckArgs,
        allRoles: [
          {
            metadata: { name: 'agg' },
            aggregationRule: { clusterRoleSelectors: [{ matchLabels: proposedLabels }] },
            rules: [],
          },
        ],
      }).outcome,
    ).toBe('conflict');
  });
});

describe('step2State', () => {
  it('enables step 2 only when the exact role exists and no binding name collides', () => {
    const existingRole = buildReaderClusterRole(['my-extension']) as unknown as ClusterRoleLike;
    expect(
      step2State({ targets: ['my-extension'], existingRole, existingBindings: [] }).enabled,
    ).toBe(true);
    expect(
      step2State({ targets: ['my-extension'], existingRole: undefined, existingBindings: [] })
        .enabled,
    ).toBe(false);
    expect(
      step2State({
        targets: ['my-extension'],
        existingRole,
        existingBindings: [crb(grantNameFor(['my-extension']), 'x', [seedSubject])],
      }).enabled,
    ).toBe(false);
  });
});

describe('submission validators', () => {
  it('no deviations for the exact reviewed manifests', () => {
    expect(
      validateRoleSubmission(buildReaderClusterRole(['my-extension']), ['my-extension']),
    ).toEqual([]);
    expect(
      validateBindingSubmission(buildReaderClusterRoleBinding(['my-extension']), ['my-extension']),
    ).toEqual([]);
  });
  it('flags a changed name, rules, roleRef, or subjects', () => {
    const renamedRole = {
      ...buildReaderClusterRole(['my-extension']),
      metadata: { ...buildReaderClusterRole(['my-extension']).metadata, name: 'other' },
    };
    expect(validateRoleSubmission(renamedRole, ['my-extension']).length).toBeGreaterThan(0);
    const rebind = {
      ...buildReaderClusterRoleBinding(['my-extension']),
      subjects: [{ kind: 'ServiceAccount', name: 'other-sa', namespace: 'ns' }],
    };
    expect(validateBindingSubmission(rebind, ['my-extension']).length).toBeGreaterThan(0);
  });
});

describe('isExactGrantMatch against API-server key order', () => {
  // The API server marshals PolicyRule in Go struct-field order (verbs
  // first); the built literal uses apiGroups first. Key-order-sensitive
  // comparisons break against live cluster data.
  it('matches a verbatim-created role whose rules arrive verbs-first', () => {
    const expected = buildReaderClusterRole(['my-extension']);
    const apiserverRole = {
      ...expected,
      rules: [
        {
          verbs: ['get', 'list', 'watch'],
          apiGroups: ['olm.operatorframework.io'],
          resources: ['clusterextensions'],
          resourceNames: ['my-extension'],
        },
      ],
    } as unknown as ClusterRoleLike;
    expect(isExactGrantMatch(apiserverRole, ['my-extension'])).toBe(true);
  });
  it('still rejects genuinely different rules regardless of key order', () => {
    const apiserverRole = {
      ...buildReaderClusterRole(['my-extension']),
      rules: [
        {
          verbs: ['get'],
          apiGroups: ['olm.operatorframework.io'],
          resources: ['clusterextensions'],
          resourceNames: ['my-extension'],
        },
      ],
    } as unknown as ClusterRoleLike;
    expect(isExactGrantMatch(apiserverRole, ['my-extension'])).toBe(false);
  });
});

describe('submission validators against API-server key order', () => {
  it('flags no deviations for a verbs-first-ordered exact role and binding', () => {
    const role = {
      ...buildReaderClusterRole(['my-extension']),
      rules: [
        {
          verbs: ['get', 'list', 'watch'],
          apiGroups: ['olm.operatorframework.io'],
          resources: ['clusterextensions'],
          resourceNames: ['my-extension'],
        },
      ],
    };
    expect(validateRoleSubmission(role, ['my-extension'])).toEqual([]);
    const binding = {
      ...buildReaderClusterRoleBinding(['my-extension']),
      subjects: [
        { namespace: 'openshift-lightspeed', name: 'lightspeed-agent', kind: 'ServiceAccount' },
      ],
    };
    expect(validateBindingSubmission(binding, ['my-extension'])).toEqual([]);
  });
});

describe('review pre-check conflict coverage and i18n codes', () => {
  it('conflicts on a differently-named ClusterRoleBinding referencing the proposed role', () => {
    expect(
      reviewPreCheck({
        ...preCheckArgs,
        clusterRoleBindingsReferencingRole: [
          crb('other-binding', grantNameFor(['my-extension']), [seedSubject]),
        ],
      }).outcome,
    ).toBe('conflict');
  });
  it('returns machine-readable conflict codes for translation at render time', () => {
    const result = reviewPreCheck({
      ...preCheckArgs,
      existingBindings: [crb(grantNameFor(['my-extension']), 'x', [seedSubject])],
    });
    expect(result.conflicts).toEqual([
      { code: 'bindingNameExists', roleName: grantNameFor(['my-extension']) },
    ]);
  });
  it('returns deviation codes, not English text', () => {
    const renamedRole = {
      ...buildReaderClusterRole(['my-extension']),
      metadata: { ...buildReaderClusterRole(['my-extension']).metadata, name: 'other' },
    };
    expect(validateRoleSubmission(renamedRole, ['my-extension'])).toEqual([
      'nameNotConflictChecked',
    ]);
    const rebind = {
      ...buildReaderClusterRoleBinding(['my-extension']),
      subjects: [{ kind: 'ServiceAccount', name: 'other-sa', namespace: 'ns' }],
    };
    expect(validateBindingSubmission(rebind, ['my-extension'])).toEqual(['subjectsDiffer']);
  });
});
