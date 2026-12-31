import { world } from './world';

export const openSystem = (url: string) => world.arriveAtSystem(url);
export const returnToSystem = openSystem;
export const startOver = () => world.reload();
