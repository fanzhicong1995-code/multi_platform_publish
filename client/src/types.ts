export interface CredentialField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  help: string;
  placeholder: string;
  generated: boolean;
  options: Array<{ value: string; label: string }>;
  filled?: boolean;
  value?: string;
}

export interface Platform {
  id: string;
  name: string;
  shortName: string;
  seal: string;
  summary: string;
  implemented: boolean;
  intended: Array<'text' | 'image' | 'video'>;
  credentialFields: CredentialField[];
}

export interface Account {
  id: string;
  platform: string;
  platformName: string;
  shortName: string;
  seal: string;
  displayName: string;
  implemented: boolean;
  credentialsComplete: boolean;
  readinessLabel: string;
  publishChannel: 'browser' | 'openapi' | null;
  browserSession: 'ready' | 'absent' | 'opening' | null;
  browserSessionDetail: string;
  credentials: CredentialField[];
  createdAtText: string | null;
  updatedAtText: string | null;
}

export interface WorkMedia {
  id: string;
  kind: 'image' | 'video';
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
}

export interface Work {
  id: string;
  title: string;
  body: string;
  media: WorkMedia[];
  createdAtText: string | null;
  updatedAtText: string | null;
}

export interface JobTarget {
  id: string;
  accountId: string | null;
  accountName: string;
  platform: string;
  platformName: string;
  shortName: string;
  seal: string;
  implemented: boolean;
  status: string;
  statusLabel: string;
  message: string;
  externalId: string | null;
  startedAtText: string | null;
  finishedAtText: string | null;
}

export interface Job {
  id: string;
  workId: string;
  workTitle: string;
  mode: 'immediate' | 'scheduled';
  modeLabel: string;
  status: string;
  statusLabel: string;
  scheduledAt: string;
  scheduledAtText: string | null;
  createdAtText: string | null;
  updatedAtText: string | null;
  targets: JobTarget[];
}

export interface Meta {
  timezone: string;
  now: string | null;
  uploadMaxBytes: number;
  maxImages: number;
  maxVideos: number;
  scheduleGraceMinutes: number;
  platforms: Platform[];
  statuses: Array<{ id: string; label: string }>;
}

export interface Session {
  needsSetup: boolean;
  user: { id: string; username: string } | null;
}
