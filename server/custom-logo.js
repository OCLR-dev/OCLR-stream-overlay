import { createCustomAssetStore } from './custom-assets.js';

export function createCustomLogoHandler(store = createCustomAssetStore()) {
  return store.httpHandler;
}
