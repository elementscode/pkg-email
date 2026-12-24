import { Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import { clockZone } from "../../format";
import { EmailAction, Message, MessageStatus } from "../../models";
import { PAGE_SIZE, listMessages } from "../../services";

/**
 * What the messages page shows. title is the page's title, for the app's
 * <title>. status and address are the filter that was asked for, and
 * status is "" for every state. total is the count of every message that
 * matches, and pageSize is the most rows a page holds. The page links to no
 * other page: its filter and its page links are queries on the page the
 * browser is on, so its template takes no links.
 */
export interface MessagesData {
  title: string;
  status: MessageStatus | "";
  address: string;
  messages: Message[];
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

/* The state a query names, or undefined for every state. */
function statusOf(word: string): MessageStatus | undefined {
  return Object.values(MessageStatus).find((status) => status === word);
}

/**
 * Loads the messages page: the log of messages, newest first, fifty to a
 * page. The query's `status` keeps one state, `q` keeps the addresses that
 * contain the text, and `page` is the page. It has a route's signature, so
 * an app's route passes its own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): MessagesData {
  authorize(EmailAction.ReadLog);

  const query = req.query ?? {};
  const status = statusOf(one(query.status));
  const address = one(query.q).trim();

  const found = listMessages({
    status,
    address,
    page: Number(one(query.page)) || 1,
  });

  return {
    title: "Sent Email",
    status: status ?? "",
    address,
    pageSize: PAGE_SIZE,
    timeZone: clockZone(),
    ...found,
  };
}
