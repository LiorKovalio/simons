import Pusher from "pusher";
import { APP_CLUSTER, APP_ID, APP_KEY, APP_SECRET } from "$app/env/private";

export const pusher = new Pusher({
  // connect to pusher
  appId: APP_ID,
  key: APP_KEY,
  secret: APP_SECRET,
  cluster: APP_CLUSTER
});

// The REST response maps channel names to their info, it is not a list.
export async function channels(): Promise<Record<string, unknown>> {
  const res = await pusher.get({ path: "/channels" });
  if (res.status === 200) {
    const body = await res.json();
    return body.channels;
  }
  console.error({ type: "channels", msg: res, });
  return {};
}
