// Bundle the same storage services used by the desktop IPC handlers for fault
// injection in disposable test processes. The shipping renderer has no test IPC.
export { ProjectService } from '../../src/main/project-service.ts';
export { createDraftSource, prepareRuntimeStorage } from '../../src/main/runtime-storage.ts';
export { inspectSourceRecovery, writeSourceCopy } from '../../src/main/source-export.ts';
export { documentStatePath } from '../../src/main/document-state.ts';
export { paperLocation, otherPaperOwner } from '../../src/main/paper-location.ts';
export { atomicWrite } from '../../src/main/files.ts';
export { ToolSettingsService } from '../../src/main/tool-settings.ts';
