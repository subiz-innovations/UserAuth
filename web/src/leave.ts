/** Every way out of the portal's own pages. The demo swaps this file for one that stays inside its pretend browser. */
export const openSystem = (url: string) => location.assign(url);
export const returnToSystem = (url: string) => location.replace(url);
/** A full reload after signing out leaves nothing of the last user in memory. */
export const startOver = () => location.reload();
