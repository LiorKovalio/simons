import { APP_CLUSTER, APP_KEY } from '$app/env/private';

export function load() {
  return { APP_CLUSTER, APP_KEY };
}
