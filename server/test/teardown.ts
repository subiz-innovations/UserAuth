export default function teardown() {
  for (const s of globalThis.servers ?? []) s.kill();
}
