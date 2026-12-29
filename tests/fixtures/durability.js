// Independent synthetic bots reuse the same token and restart update IDs at 1.
// Keep the real transaction and admission paths, advancing only the pacing clock.
export function isolatedJournal() {
  const snapshots = new Map();
  let now = 0;
  return {
    now: () => now,
    sleep(ms) {
      now += ms;
    },
    store: {
      transaction(key, change) {
        const draft = JSON.parse(snapshots.get(key) ?? '{}');
        const result = change(draft);
        snapshots.set(key, JSON.stringify(draft));
        return result;
      },
    },
  };
}
