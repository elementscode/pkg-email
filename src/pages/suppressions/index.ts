import { Request, Response } from "@elements/app";
import { authorize, may } from "../../configure";
import { clockZone } from "../../format";
import { EmailAction, Suppression } from "../../models";
import { PAGE_SIZE, listSuppressions } from "../../services";

/**
 * What the suppressions page shows. title is the page's title, for the
 * app's <title>. canManage
 * is whether the current session may add and remove addresses: without it
 * the page only lists them. suppressions is one page of the list, total is
 * the count of every address on the list, page and pages are the page
 * shown and how many there are, and pageSize is the most rows a page holds.
 * The page links to no other page: its page links are queries on the page
 * the browser is on, so its template takes no links.
 */
export interface SuppressionsData {
  title: string;
  canManage: boolean;
  suppressions: Suppression[];
  total: number;
  page: number;
  pages: number;
  pageSize: number;

  /** The time zone the page writes its times in: the server's. Left out, the times are in UTC. */
  timeZone?: string;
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
    title: "Suppressed Addresses",
    canManage: may(EmailAction.ManageSuppressions),
    pageSize: PAGE_SIZE,
    timeZone: clockZone(),
    ...found,
  };
}
