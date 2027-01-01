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
  status?: 'missing_init_data' | 'missing_bot_token' | 'invalid_init_data' | 'banned' | string;
  channels_passed?: boolean;
  already_verified?: boolean;
  admin_bypass?: boolean;
  device_epoch?: number;
  bot_handle?: string;
  bot_link?: string;
  first_name?: string;
  error?: string;
}

export interface DeviceVerifyResponse {
  ok: boolean;
  status?:
    | 'verified'
    | 'bypassed'
    | 'duplicate'
    | 'flagged'
    | 'channels_missing'
    | 'missing_init_data'
    | 'missing_bot_token'
    | 'invalid_init_data'
    | 'rate_limited'
    | string;
  admin_bypass?: boolean;
  masked_device?: string;
  device_epoch?: number;
  bot_handle?: string;
  bot_link?: string;
  error?: string;
}
