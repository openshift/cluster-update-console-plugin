/** @jest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { useK8sModels, useK8sWatchResource } from '@openshift-console/dynamic-plugin-sdk';
import { useReaderGrantStatus } from '../hooks/useReaderGrantStatus';
import { LightspeedAgenticRun, RemediationOption } from '../models/agenticrun';

jest.mock('@openshift-console/dynamic-plugin-sdk', () => ({
  ...jest.requireActual('@openshift-console/dynamic-plugin-sdk'),
  // The SDK contract is [models, inFlight]; false means discovery finished.
  useK8sModels: jest.fn(() => [
    {
      'olm.operatorframework.io~v1~ClusterExtension': {
        apiGroup: 'olm.operatorframework.io',
        plural: 'clusterextensions',
      },
    },
    false,
  ]),
  useK8sWatchResource: jest.fn(),
}));

const run = (targetCluster?: string): LightspeedAgenticRun =>
  ({
    metadata: { name: 'run', namespace: 'openshift-lightspeed' },
    spec: { targetCluster },
  }) as LightspeedAgenticRun;

const option = (resourceNames?: string[]): RemediationOption => ({
  title: 'opt',
  rbac: resourceNames
    ? {
        clusterScoped: [
          {
            apiGroups: ['olm.operatorframework.io'],
            resources: ['clusterextensions'],
            verbs: ['patch'],
            resourceNames,
            justification: '',
          },
        ],
      }
    : undefined,
});

const watchState = {
  AgenticRun: [[], true, null],
  ClusterExtension: [[{ metadata: { name: 'my-extension' } }], true, null],
  ClusterRoleBinding: [[], true, null],
  ClusterRole: [[], true, null],
  RoleBinding: [[], true, null],
};

const setWatch = (overrides: Record<string, unknown>) => {
  (useK8sWatchResource as jest.Mock).mockImplementation(
    (query: { groupVersionKind?: { kind?: string } } | null) => {
      // A null query is the SDK's skip mechanism: [undefined, true, undefined].
      if (!query) return [undefined, true, undefined];
      const state = { ...watchState, ...overrides }[query.groupVersionKind!.kind!];
      return state ?? [[], false, null];
    },
  );
};

const view = (args: { run?: LightspeedAgenticRun; selectedOption?: RemediationOption }) =>
  renderHook(() => useReaderGrantStatus(args)).result.current;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('useReaderGrantStatus', () => {
  it('reports the generic inventory advisory with no plan signal', () => {
    setWatch({});
    const state = view({ run: run(), selectedOption: undefined });
    expect(state.inventoryAdvisory).toBe(true);
    expect(state.planStatus).toBe('notApplicable');
  });
  it('spoke-targeted runs are notApplicable even with an OLMv1 option', () => {
    setWatch({});
    const state = view({ run: run('spoke-cluster'), selectedOption: option(['my-extension']) });
    expect(state.planStatus).toBe('notApplicable');
  });
  it('tier 1 default: uncovered configuration reports unableToVerify, never missing', () => {
    setWatch({});
    const state = view({ run: run(), selectedOption: option(['my-extension']) });
    expect(state.planStatus).toBe('unableToVerify');
  });
  it('found when a seed binding references a role whose live rules cover the named requests', () => {
    setWatch({
      ClusterRoleBinding: [
        [
          {
            metadata: { name: 'seed' },
            roleRef: { kind: 'ClusterRole', name: 'reader' },
            subjects: [
              {
                kind: 'ServiceAccount',
                name: 'lightspeed-agent',
                namespace: 'openshift-lightspeed',
              },
            ],
          },
        ],
        true,
        null,
      ],
      ClusterRole: [
        [
          {
            metadata: { name: 'reader' },
            rules: [
              {
                apiGroups: ['olm.operatorframework.io'],
                resources: ['clusterextensions'],
                verbs: ['get', 'list', 'watch'],
              },
            ],
          },
        ],
        true,
        null,
      ],
    });
    const state = view({ run: run(), selectedOption: option(['my-extension']) });
    expect(state.planStatus).toBe('found');
  });
  it('cached covering rules never report found once a required RBAC watch errors', () => {
    // Console keeps the previous list data when a refresh fails, so a watch
    // can return both covering data and an error. The error must win.
    setWatch({
      ClusterRoleBinding: [
        [
          {
            metadata: { name: 'seed' },
            roleRef: { kind: 'ClusterRole', name: 'reader' },
            subjects: [
              {
                kind: 'ServiceAccount',
                name: 'lightspeed-agent',
                namespace: 'openshift-lightspeed',
              },
            ],
          },
        ],
        true,
        null,
      ],
      ClusterRole: [
        [
          {
            metadata: { name: 'reader' },
            rules: [
              {
                apiGroups: ['olm.operatorframework.io'],
                resources: ['clusterextensions'],
                verbs: ['get', 'list', 'watch'],
              },
            ],
          },
        ],
        true,
        new Error('forbidden'),
      ],
    });
    const state = view({ run: run(), selectedOption: option(['my-extension']) });
    expect(state.planStatus).toBe('unableToVerify');
  });
  it('dangling seed binding contributes no rules and yields unableToVerify at tier 1', () => {
    setWatch({
      ClusterRoleBinding: [
        [
          {
            metadata: { name: 'seed' },
            roleRef: { kind: 'ClusterRole', name: 'missing' },
            subjects: [
              {
                kind: 'ServiceAccount',
                name: 'lightspeed-agent',
                namespace: 'openshift-lightspeed',
              },
            ],
          },
        ],
        true,
        null,
      ],
    });
    const state = view({ run: run(), selectedOption: option(['my-extension']) });
    expect(state.planStatus).toBe('unableToVerify');
  });
  it('pending watches stay quiet', () => {
    setWatch({ ClusterRoleBinding: [[], false, null] });
    const state = view({ run: run(), selectedOption: option(['my-extension']) });
    expect(state.planStatus).toBe('quiet');
  });
});

it('skips RBAC watches when the ClusterExtension API is not served', () => {
  (useK8sModels as jest.Mock).mockReturnValue([{}, false]);
  setWatch({});
  view({ run: run(), selectedOption: option(['my-extension']) });
  const calls = (useK8sWatchResource as jest.Mock).mock.calls.map((c) => c[0]);
  expect(calls.filter((q) => q?.groupVersionKind?.kind === 'ClusterRoleBinding').length).toBe(0);
  expect(calls.filter((q) => q?.groupVersionKind?.kind === 'ClusterRole').length).toBe(0);
  expect(calls.filter((q) => q === null).length).toBeGreaterThan(0);
});

it('stays quiet and skips RBAC watches while model discovery is still in flight', () => {
  // The SDK returns inFlight=true until discovery finishes; treating it as
  // "loaded" disabled every RBAC watch right after discovery completed.
  (useK8sModels as jest.Mock).mockReturnValue([
    {
      'olm.operatorframework.io~v1~ClusterExtension': {
        apiGroup: 'olm.operatorframework.io',
        plural: 'clusterextensions',
      },
    },
    true,
  ]);
  setWatch({});
  const state = view({ run: run(), selectedOption: option(['my-extension']) });
  expect(state.planStatus).toBe('quiet');
  const calls = (useK8sWatchResource as jest.Mock).mock.calls.map((c) => c[0]);
  expect(calls.filter((q) => q?.groupVersionKind?.kind === 'ClusterRoleBinding').length).toBe(0);
  expect(calls.filter((q) => q?.groupVersionKind?.kind === 'ClusterRole').length).toBe(0);
});
