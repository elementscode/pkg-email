import { Request, Response } from "@elements/app";
import { authorize, emailOptions, may } from "../../configure";
import { EmailAction, Suppression } from "../../models";
import { PAGE_SIZE, listSuppressions } from "../../services";

/**
 * What the suppressions page shows. title is the page's title, for the
 * app's <title>. path is the email path from the app's config. canManage
 * is whether the current session may add and remove addresses: without it
 * the page only lists them. suppressions is one page of the list, total is
 * the count of every address on the list, page and pages are the page
 * shown and how many there are, and pageSize is the most rows a page holds.
 */
export interface SuppressionsData {
  title: string;
  path: string;
  canManage: boolean;
  suppressions: Suppression[];
  total: number;
  page: number;
  pages: number;
  pageSize: number;
}

/* One value of a query parameter that may be given more than once. */
function one(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/**
 * Loads the suppressions page: the addresses no mail is sent to, the
 * latest first, fifty to a page. The query's `page` is the page. It has a
 * route's signature, so an app's route passes its own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): SuppressionsData {
  authorize(EmailAction.ReadLog);

  const query = req.query ?? {};
  const found = listSuppressions({ page: Number(one(query.page)) || 1 });

  return {
    title: "Suppressions",
    path: emailOptions().path,
    canManage: may(EmailAction.ManageSuppressions),
    pageSize: PAGE_SIZE,
    ...found,
  };
}
