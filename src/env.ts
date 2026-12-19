import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	APP_CLUSTER: { static: true },
	APP_KEY: { static: true },
	APP_ID: { static: true },
	APP_SECRET: { static: true },
	APP_SIMON_SECRET: { static: true }
});
