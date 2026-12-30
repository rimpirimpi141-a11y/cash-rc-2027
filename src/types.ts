export interface DeviceSignals {
  fingerprint: string;
  webdriver: boolean;
  renderer: string;
  timezone: string;
  languagesCount: number;
  touchPoints: number;
  emulatorHint: boolean;
}

export interface DeviceGateStatus {
  ok: boolean;
  channels_passed: boolean;
  already_verified: boolean;
  device_epoch: number;
  bot_handle: string;
  first_name: string;
  preview_mode?: boolean;
  error?: string;
}

export interface DeviceVerifyResponse {
  ok: boolean;
  status?: 'verified' | 'duplicate' | 'flagged' | 'channels_missing' | string;
  masked_device?: string;
  device_epoch?: number;
  bot_handle?: string;
  preview_mode?: boolean;
  error?: string;
}
