/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { OlmReaderRbacBanner } from '../components/update-plan/OlmReaderRbacBanner';
import { I18N_NAMESPACE } from '../utils/constants';

const i18n = createInstance();
const view = (planStatus: string, inventoryAdvisory = false) =>
  render(
    <I18nextProvider i18n={i18n}>
      <OlmReaderRbacBanner
        planStatus={planStatus as never}
        inventoryAdvisory={inventoryAdvisory}
        targets={['my-extension']}
      />
    </I18nextProvider>,
  );

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    defaultNS: I18N_NAMESPACE,
    resources: {
      en: {
        [I18N_NAMESPACE]: jest.requireActual(
          '../../locales/en/plugin__cluster-update-console-plugin.json',
        ),
      },
    },
  });
});

it('renders nothing for notApplicable without inventory, quiet, or found', () => {
  const { container } = view('notApplicable');
  expect(container.textContent).toBe('');
  view('quiet');
  view('found');
  expect(container.textContent).toBe('');
});

it('shows the generic inventory advisory for notApplicable with inventory present', () => {
  view('notApplicable', true);
  expect(
    screen.getByRole('heading', { name: /ClusterExtensions detected/i }).textContent,
  ).toContain('ClusterExtensions');
});

it('shows guidance (not the create flow) for unableToVerify', () => {
  view('unableToVerify');
  expect(
    screen.getByRole('heading', { name: /Unable to verify Lightspeed reader configuration/i })
      .textContent,
  ).toContain('Unable to verify');
  expect(screen.queryByRole('button', { name: /Review RBAC/i })).toBeNull();
});

it('shows a warning with manual grant guidance (no create flow) for missing', () => {
  view('missing');
  expect(
    screen.getByRole('heading', { name: /missing read access to ClusterExtensions/i }).textContent,
  ).toContain('missing read access');
  expect(screen.getByText(/Grant the Lightspeed reader identity/i).textContent).toContain(
    'my-extension',
  );
  expect(screen.queryByRole('button', { name: /Review RBAC/i })).toBeNull();
});
