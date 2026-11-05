import { test, expect } from '../support/fixtures';

const CLUSTER_UPDATE_PATH = '/administration/cluster-update';

test.describe('Cluster Update Console Plugin', () => {
  test('should load the cluster update page', async ({ page }) => {
    await page.goto(CLUSTER_UPDATE_PATH);

    // Verify page title
    await expect(page).toHaveTitle(/Cluster Update/);

    // Verify main heading exists
    const heading = page.locator('h1').first();
    await expect(heading).toBeVisible();
  });

  test('should display the two tabs', async ({ page }) => {
    await page.goto(CLUSTER_UPDATE_PATH);

    // Check for tab navigation (Update history tab removed for Tech Preview)
    const updatePlanTab = page.getByRole('tab', { name: 'Updates plan' });
    const activePlansTab = page.getByRole('tab', { name: 'Active update plans' });

    await expect(updatePlanTab).toBeVisible();
    await expect(activePlansTab).toBeVisible();
  });

  test('should navigate between tabs', async ({ page }) => {
    await page.goto(CLUSTER_UPDATE_PATH);

    // Click Active Update Plans tab
    const activePlansTab = page.getByRole('tab', { name: 'Active update plans' });
    await activePlansTab.click();
    await expect(activePlansTab).toHaveAttribute('aria-selected', 'true');

    // Click back to Updates Plan tab
    const updatePlanTab = page.getByRole('tab', { name: 'Updates plan' });
    await updatePlanTab.click();
    await expect(updatePlanTab).toHaveAttribute('aria-selected', 'true');
  });
});
