import { Router } from "@elements/app";
import { NOTIFICATION_MAX_BYTES } from "./events";
import webhook from "./webhook";

/**
 * The webhook Amazon SNS posts delivery, bounce and complaint
 * notifications to, which is the router's only route. The pages are not
 * here: the app routes each one itself. The route is relative, so the app
 * mounts the router at any path it likes:
 *
 *   import { router as emailRouter } from "@elements/email/router";
 *
 *   app.route("/email/hooks/*", emailRouter);
 *
 * The address to subscribe to the SNS topic is then the app's URL, that
 * path and "/sns": `https://<the app>/email/hooks/sns`.
 *
 * @server
 */
export const router: Router = new Router();

// The route reads a body of 1 MB at most, which is above the largest
// message Amazon SNS sends.
router.route({
  method: "post",
  path: "/sns",
  maxUpload: NOTIFICATION_MAX_BYTES,
  handler: webhook,
});
