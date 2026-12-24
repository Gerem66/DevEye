/**
 * Le harnais des tests de composants, pour le client d'un module :
 * `deveye-sdk-client/testing`. Voir `Docs/FEATURE_SDK.md`, « Tests de composants ».
 */
export { liveCursorsOff } from '@/live/cursorSurface';
export { ViewScope } from '@/telemetry/ViewScope';
export { Refusal, fakeServer, type FakeFeature, type FakeServer } from '@/test/fakeServer';
export { paperCell, readPaperCell, type PaperCiphers } from '@/test/paperCipher';
