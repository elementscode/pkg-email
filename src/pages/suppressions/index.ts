import { Request, Response } from "@elements/app";
import { authorize, emailOptions, may } from "../../configure";
import { EmailAction, Suppression } from "../../models";
import { listSuppressions } from "../../services";

/**
 * What the suppressions page shows. title is the page's title, for the
 * app's <title>. path is the email path from the app's config. canManage
 * is whether the current session may add and remove addresses: without it
 * the page only lists them.
 */
export interface SuppressionsData {
  title: string;
  path: string;
  canManage: boolean;
  suppressions: Suppression[];
}

/**
 * Loads the suppressions page: every address no mail is sent to, the
 * latest first. It has a route's signature, so an app's route passes its
 * own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): SuppressionsData {
  authorize(EmailAction.ReadLog);

  return {
    title: "Suppressions",
    path: emailOptions().path,
    canManage: may(EmailAction.ManageSuppressions),
    suppressions: listSuppressions(),
  };
}
