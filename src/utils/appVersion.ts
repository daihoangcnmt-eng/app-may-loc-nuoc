export const APP_STAGE = typeof __APP_STAGE__ !== 'undefined' ? __APP_STAGE__ : 'Chặng 4D';
export const APP_COMMIT = typeof __APP_COMMIT__ !== 'undefined' ? __APP_COMMIT__ : 'local';
export const APP_BUILD_TIME = typeof __APP_BUILD_TIME__ !== 'undefined' ? __APP_BUILD_TIME__ : '';

export const APP_VERSION_SHORT = `${APP_STAGE} – ${APP_COMMIT}${APP_BUILD_TIME ? ` – ${APP_BUILD_TIME}` : ''}`;
export const APP_VERSION_LABEL = `Phiên bản: ${APP_VERSION_SHORT}`;
