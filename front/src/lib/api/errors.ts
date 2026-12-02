import axios from "axios";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
const backendMessages: Record<string, string> = {
  INVALID_CREDENTIALS: "Email or password is incorrect.",
  EMAIL_ALREADY_REGISTERED: "An account already exists for this email.",
  AUTHENTICATION_REQUIRED: "Sign in to continue.",
  INVALID_TOKEN: "Your access token is invalid.",
  TOKEN_EXPIRED: "Your session expired. Sign in again.",
  UNSUPPORTED_FILE_TYPE:
    "This file type is not supported. Choose .md, .txt, .docx, .pdf, .xlsx, .xls, .csv, .png, .jpg, or .jpeg.",
  MIME_TYPE_MISMATCH: "The file content type does not match its extension.",
  FILE_TOO_LARGE: "The file exceeds the backend per-file upload limit.",
  EMPTY_FILE: "The selected file is empty.",
  FILES_REQUIRED: "Select at least one file.",
  FILE_REQUIRED: "Select a file to upload.",
  BATCH_LIMIT_EXCEEDED:
    "The upload batch exceeds the backend count or combined size limit.",
  QUERY_REQUIRED: "Enter a search query.",
  INVALID_SEARCH_LIMIT: "Search limit must be between one and eight.",
  DOCUMENT_NOT_FOUND: "The document was not found in this workspace.",
  JOB_NOT_FOUND: "The job was not found in this workspace.",
  INVALID_MESSAGE: "Enter a message of up to 6000 characters.",
  INVALID_CONVERSATION_ID: "The conversation ID is invalid.",
  INVALID_CONVERSATION_TITLE:
    "Conversation titles must contain 1–120 characters.",
  CONVERSATION_NOT_FOUND: "This conversation is unavailable in your account.",
  USER_NOT_FOUND: "No registered user was found for that email.",
  MEMBERSHIP_EXISTS: "This user is already a member of the workspace.",
  TENANT_MEMBER_NOT_FOUND: "The workspace member could not be found.",
  SUPER_ADMIN_ASSIGNMENT_REQUIRES_PLATFORM_ADMIN:
    "Only a platform administrator can assign the super administrator role.",
  TENANT_ACCESS_DENIED: "You do not have access to this workspace.",
  P2022:
    "The backend database is missing migration 202611070002_document_versions. Ask the backend operator to apply the migration.",
  INSTALLATION_OWNER_NOT_CONFIGURED:
    "Owner-only tools are unavailable until the backend configures INSTALLATION_OWNER_USER_ID.",
  INSTALLATION_OWNER_REQUIRED:
    "Only the configured installation owner can manage providers and custom tools.",
  INVALID_TOOL_NAME:
    "Use a unique lowercase tool name such as crm_contact_search.",
  INVALID_SCHEMA:
    "Check the restricted JSON Schema. Input objects must be closed; the default output schema accepts any bounded JSON object.",
  INVALID_ENDPOINT:
    "Enter a valid full HTTPS endpoint without credentials, query, fragment, or unsafe path segments.",
  INVALID_ENDPOINT_CONFIGURATION:
    "Use a full HTTPS endpoint without legacy connection profile or path fields.",
  INVALID_TOOL_DESCRIPTION:
    "Enter an AI-facing description between 3 and 500 characters.",
  INVALID_DISPLAY_NAME: "Enter a valid display name of at most 100 characters.",
  INVALID_PARAMETERS:
    "The backend accepts up to 20 supported input parameters.",
  INVALID_PARAMETER:
    "Check parameter names, types, descriptions, and required flags.",
  INVALID_PARAMETER_CONFIGURATION:
    "Use either visual parameters or raw input schema and query mappings, not both.",
  INVALID_QUERY_PARAMETER:
    "Use a valid, unique API query parameter name.",
  INVALID_AUTH_CONFIGURATION:
    "Check the authentication header, prefix, and credential value.",
  CUSTOM_TOOL_ENCRYPTION_NOT_CONFIGURED:
    "Custom tool credentials cannot be saved because backend encryption is not configured.",
  AUTH_SECRET_REQUIRED:
    "Enter a credential for the selected authentication method.",
  DNS_FAILURE: "The endpoint hostname could not be resolved by the backend.",
  ADDRESS_NOT_ALLOWED:
    "The endpoint resolves to a non-public address and was blocked.",
  PRIVATE_DESTINATION_NOT_APPROVED:
    "This private destination needs an exact approval for the current hostname, port, and IP addresses.",
  PRIVATE_DESTINATION_REAPPROVAL_REQUIRED:
    "The destination changed. Request a new approval for the current hostname, port, and IP addresses.",
  PRIVATE_DESTINATION_OPT_IN_REQUIRED:
    "Enable private destination access for this connection profile before requesting approval.",
  INVALID_PRIVATE_DESTINATION_ADDRESSES:
    "The backend resolved an invalid set of private destination IP addresses.",
  HTTP_STATUS: "The endpoint returned a non-success HTTP status.",
  CONTENT_TYPE_INVALID: "The endpoint must return JSON.",
  REDIRECT_REJECTED: "The endpoint redirected the request; redirects are blocked.",
  RESPONSE_TOO_LARGE: "The endpoint response exceeded the configured size limit.",
  OUTPUT_SCHEMA_MISMATCH: "The endpoint response did not match the output schema.",
  INVALID_PATH:
    "The legacy relative path is invalid. New integrations should use a full HTTPS endpoint.",
  INVALID_QUERY_MAPPINGS:
    "Map up to 20 valid API query parameter names to top-level input properties.",
  CONNECTION_PROFILE_UNAVAILABLE:
    "Choose an approved connection profile returned by the backend.",
  INVALID_TIMEOUT: "Choose a timeout within the backend-supported range.",
  INVALID_RESPONSE_LIMIT:
    "Choose a response limit within the backend-supported range.",
  TOOL_NAME_EXISTS: "A custom tool with this name already exists.",
  CUSTOM_TOOL_NOT_FOUND: "This custom tool is no longer available.",
};
export function normalizeApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (!axios.isAxiosError(error))
    return new ApiError("Something went wrong. Please try again.");
  if (!error.response)
    return new ApiError(
      error.code === "ECONNABORTED"
        ? "The request timed out. Please try again."
        : "Could not reach the API. Check your connection and try again.",
      undefined,
      error.code,
    );
  const status = error.response.status;
  const payload = error.response.data as
    { error?: unknown; message?: unknown; code?: unknown } | undefined;
  const rawCode =
    typeof payload?.code === "string"
      ? payload.code
      : typeof payload?.message === "string"
        ? payload.message
        : typeof payload?.error === "string"
          ? payload.error
          : undefined;
  const code = rawCode && /^[A-Z0-9_]+$/.test(rawCode) ? rawCode : undefined;
  const messages: Record<number, string> = {
    400: "The request was not accepted. Check the input and try again.",
    401: "Your session has expired. Sign in again.",
    403: "You are not authorized to access this workspace or resource.",
    404: "The requested resource could not be found.",
    413: "The file exceeds the backend upload limit.",
    429: "The service is busy. Wait a moment and try again.",
    500: "The service encountered an error. Please try again later.",
  };
  return new ApiError(
    (code && backendMessages[code]) ||
      messages[status] ||
      (status >= 500
        ? "The service encountered an error. Please try again later."
        : `The request failed (${status}).`),
    status,
    code,
  );
}
