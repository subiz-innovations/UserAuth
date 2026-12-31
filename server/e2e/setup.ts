import setup from '../test/setup.js';
import teardown from '../test/teardown.js';

export default async function globalSetup() {
  await setup();
  return () => teardown();
}
