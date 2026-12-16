import { KIT_VERSION } from '../src/version';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pkg = require('../package.json');

it('KIT_VERSION matches package.json', () => {
  expect(KIT_VERSION).toBe(pkg.version);
});
