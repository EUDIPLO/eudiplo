import { inject, Injectable } from '@angular/core';
import { appControllerGetFrontendConfig, type FrontendConfigResponseDto } from '@eudiplo/sdk-core';
import { ApiService } from '../core';

export type ConfigImportMode = 'disabled' | 'create' | 'upsert' | 'replace';
/** How the management API authenticates; with `generic` the identity provider manages clients and people. */
export type AuthMode = 'builtin' | 'keycloak' | 'generic';

/** Which session log entries the backend stores. */
export type SessionLogStore = FrontendConfigResponseDto['sessionLogStore'];

export interface FrontendConfig {
  configImportMode: ConfigImportMode;
  /** The backend's `PUBLIC_URL`; missing when the backend does not report it. */
  publicUrl?: string;
  /** Missing when the backend does not report it. */
  authMode?: AuthMode;
  /** Missing when the backend does not report it. */
  sessionLogStore?: SessionLogStore;
}

@Injectable({ providedIn: 'root' })
export class FrontendConfigService {
  private readonly apiService = inject(ApiService);
  private config: FrontendConfig | null = null;
  /** Instance URL the cached config belongs to; signing in to another instance reloads it. */
  private configBaseUrl?: string;
  private configPromise: Promise<FrontendConfig | null> | null = null;

  async getConfig(): Promise<FrontendConfig | null> {
    const baseUrl = this.apiService.getBaseUrl();
    if (this.config && this.configBaseUrl === baseUrl) return this.config;
    if (this.configPromise !== null) return this.configPromise;

    this.configPromise = appControllerGetFrontendConfig()
      .then((response) => {
        const data = response.data as FrontendConfigResponseDto | undefined;
        this.config = data?.configImportMode
          ? {
              configImportMode: data.configImportMode,
              publicUrl: data.publicUrl || undefined,
              authMode: data.authMode,
              sessionLogStore: data.sessionLogStore,
            }
          : null;
        this.configBaseUrl = baseUrl;
        return this.config;
      })
      .catch(() => null)
      .finally(() => {
        this.configPromise = null;
      });

    return this.configPromise;
  }

  get configImportMode(): ConfigImportMode | null {
    return this.currentConfig?.configImportMode ?? null;
  }

  /** The authentication mode once the config is loaded, else null. */
  get authMode(): AuthMode | null {
    return this.currentConfig?.authMode ?? null;
  }

  /** The cached config while it belongs to the instance signed in to; another instance's is none. */
  private get currentConfig(): FrontendConfig | null {
    return this.configBaseUrl === this.apiService.getBaseUrl() ? this.config : null;
  }
}
