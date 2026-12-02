import type { APP_DOCUMENT_STATUS, APP_DOCUMENT_VERSION_STATUS, DOCUMENT_LIST_STATUSES, DOCUMENT_PROGRESS_STATUS } from './documents.constants.js';

export type AppDocumentStatus = (typeof APP_DOCUMENT_STATUS)[keyof typeof APP_DOCUMENT_STATUS];
export type AppDocumentVersionStatus = (typeof APP_DOCUMENT_VERSION_STATUS)[keyof typeof APP_DOCUMENT_VERSION_STATUS];
export type DocumentProgressStatus = (typeof DOCUMENT_PROGRESS_STATUS)[keyof typeof DOCUMENT_PROGRESS_STATUS];
export type DocumentListStatus = (typeof DOCUMENT_LIST_STATUSES)[number];
