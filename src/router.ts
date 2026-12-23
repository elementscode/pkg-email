import { Router } from "@elements/app";
import webhook from "./webhook";

/**
 * The webhook Amazon SNS posts delivery, bounce and complaint
 * notifications to, which is the router's only route. The pages are not
 * here: the app routes each one itself. The app mounts the router under
 * the path it passed to configure:
 *
 *   import { router as emailRouter } from "@elements/email/router";
 *
 *   app.route("/email/hooks/*", emailRouter);
 *
 * The address to subscribe to the SNS topic is then
 * `https://<the app>/email/hooks/sns`.
 *
 * @server
 */
export const router: Router = new Router();

router.route({
  method: "post",
  path: "/sns",
  handler: webhook,
});
