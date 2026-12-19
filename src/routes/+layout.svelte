<script>
  import "../app.css";
  import { dev } from '$app/env';
</script>

<svelte:head>
  <!-- The insights endpoint is served by the deployment platform
       only; requesting it in dev 404s and logs a console error, so
       load it in production builds only. -->
  {#if !dev}
    <script defer src="/_vercel/insights/script.js"></script>
  {/if}
</svelte:head>

<slot />
