# Tags

A **tag** is a coloured label the user puts on messages: the same tag across folders and accounts,
kept on the mail server so other clients see it. It is kept the way [Handled](filters.md#handled)
can be: an IMAP keyword where the server keeps keywords, a Gmail label on Gmail.

**Maturity: Done**

## The user's tags

Each user has their own list of tags (`app.tag`), made, renamed, coloured, ordered and deleted in
*Settings › Tags*, and listed in that order wherever tags are offered. An agent can only make
one ([MCP](#mcp)).

| Field | Rule |
| --- | --- |
| `name` | 1 to 40 characters, trimmed; no control or format characters, no `/`, `*`, `%`, `"` or backslash; not one of Gmail's own labels (`INBOX`, `Sent`, `Starred`, `Important`, `Spam`, `Trash`, `All Mail`…) nor starting `[Gmail]`, `[Google Mail]` or `CATEGORY_`, in any case, as Gmail could not keep the label. Unique for the user, ignoring case (`tag_exists`). |
| `colour` | One of a palette of 8: `gray`, `blue`, `violet`, `green`, `terracotta`, `rose`, `amber`, `teal`. Readable in light and dark, as the accents are. |
| `position` | The order; `PUT /tags/order` sets it whole. |
| `keyword` | The IMAP keyword, set when the tag is made and never changed (below). |
| `label` | The Gmail label: the name the tag was made with, never changed; ` 2`, ` 3`… added when another of the user's tags keeps that label (renamed since), as Gmail compares labels ignoring case. |

At most **50** tags a user (`too_many`).

### Keyword

A tag's keyword is made from its name as Thunderbird makes its own: lower case, each run of spaces
an `_` (`Next trip` → `next_trip`), so a tag of the same name made there is the same tag. When that
is not an atom of ASCII letters, digits, `_`, `-` and `.` of 64 characters at most (a name with
`è`, `&` or `:`), starts with `$`, is one of the keywords that mean something else (`$Junk`,
`$Forwarded`…, as for Handled), is another of the user's tags' keyword or the keyword one of the
user's accounts keeps Handled as, the keyword is `$MailroomTag-` and 8 random letters and digits.
Servers compare keywords ignoring case.

### Renaming and deleting

- **Renaming** changes only Mailroom's name: the keyword and the Gmail label stay, so tagged mail
  stays tagged. Other clients go on showing the keyword or the label it was made with.
- **Deleting** a tag takes it off Mailroom's lists; the mail keeps the keyword or the label, which
  nothing removes (a tag of that name made again is a new keyword). On Gmail its label shows again
  as a folder. A tag that a filter looks at or sets cannot be deleted (`409` `tag_in_use`,
  `detail.rule_sets`: up to 10 `{id, name}`).

## On the server

| Account | The tag is kept as |
| --- | --- |
| A server that keeps keywords (PERMANENTFLAGS holds `\*`) | The keyword. |
| Gmail (`X-GM-EXT-1`) | The label, created on the account when first used. |
| Neither | Nothing: tagging is `unsupported` there ("This mail server keeps no keywords in this folder, so it cannot keep tags"), as Handled is. |

- **Gmail labels.** A tag's label is left out of Mailroom's folder list, pickers and index sync
  on every Gmail account, as the label Handled is kept as is. Only the tags made in Mailroom are
  tags: the user's other Gmail labels stay folders. A tag made with the name of a label the user
  already has takes that label over: its mail shows the tag, and the folder leaves the list.
  Gmail leaves a folder's own label out of its messages' labels, so a message read in the tag's
  label folder holds the tag too.
- **Reading.** A message holds a tag when its keywords hold the tag's keyword (any case) or, on
  Gmail, its labels hold the tag's label. A list read live asks Gmail for `X-GM-LABELS` whenever
  the user has a tag; the [index](mail-client.md#index) already keeps each message's keywords and
  labels, so lists, searches and views read from it need no new column.
- **Writing.** Tagging stores the keyword (`+FLAGS.SILENT`) or adds the label
  (`+X-GM-LABELS.SILENT`); untagging removes it. Nothing is read back but the flags, as a flag
  change reads them.

## Tagging

- **Web.** Tag chips (the tag's name on its colour) on rows, after the subject, and in the message
  view, under the subject. Tag and untag from the open message's bar and a selection's bar (the
  *Tag* quick action, a picker listing the tags with a tick on those every chosen message holds,
  a dash on those some hold, *Apply* adding what was ticked and taking off what was cleared, and
  *Manage tags* to *Settings › Tags*), a row's menu, the command palette (*Tag…*), and the key `l`
  (opens the picker). A row of a conversation tags every message of it. A chip's own `×` (in the
  message view only; a row's chips are only shown) untags that message. Undo sets back what it
  changed, message by message; not after tagging a conversation's row, as what its older
  messages held is not known. Not offered on every message a search matches: the REST bulk
  action does that.
- **Settings › Tags** (under *Reading*): the tags in order, each moved up or down, edited (name and
  colour) or deleted, once confirmed; *New tag*. The colours are checked at 4.5:1 for the chip's text in light and
  dark (`web/src/theme/contrast.node.test.ts`).
- **Filter editor.** A tag criterion or action picks one of the user's tags by name; a keyword none
  of them keeps (a tag made elsewhere) shows as it is.
- **REST.** `POST /messages/tag` `{"refs": [...], "add": [tag ids], "remove": [tag ids]}`: up to
  50 refs and 10 tags, at least one tag, none in both. Answered as [`POST /messages/flag`](mail-client.md#rest-routes)
  is, each message's `tags` (ids) read back. A tag that is not the user's is `404`
  `tag_not_found`.
  `POST /messages/bulk` takes `{"kind": "tag", "add", "remove"}` for every message a search
  matches.
- **Each row's `tags`**: the ids of the user's tags the message holds, in the user's order, on
  every list, search, view, thread and message answer.
- **Audit.** Each tagged message is an audit item with `tags_added` / `tags_removed` (keywords).

## Search and views

`tag:<name>` matches messages holding the tag (its name ignoring case; quoted when it has spaces:
`tag:"Next trip"`), `-tag:<name>` those that do not. A search asked for with a name that is
none of the user's tags is refused (`unknown_tag`); a saved or quick view whose tag was deleted
since matches nothing by it. On the
index it is the keyword or the label; live it is `KEYWORD <keyword>` or, on Gmail,
`X-GM-LABELS <label>`; where a server keeps neither it matches nothing, also when
the server refuses to search by keyword, as Microsoft's does.

## Filters

- Criteria `has_tag` and `lacks_tag`, `{"tag": "<keyword>"}`.
- Actions `add_tag` and `remove_tag`, `{"tag": "<keyword>"}`: `unsupported` where the account keeps
  no tags. A filter cannot remove a tag in the folder of its own Gmail label.
- The spec names the tag by its keyword, which never changes; the editor shows its name. A tag
  cannot be deleted while a filter uses it. A keyword that is none of the user's tags is looked
  at and set as a keyword, but matches nothing on Gmail, where adding or removing it is
  `invalid_argument`.

## MCP

- `tags_list`: the user's tags, `name`, `colour` and `keyword`, in order.
- `messages_tag`: refs (as `messages_flag` takes them) and tag names to `add` and `remove`,
  matched in any case, 10 at most together and each once; a name no tag has is refused
  (`unknown_tag`). The answer is `messages_flag`'s, each message's tags named.
- `matching_act` tags or untags everything a search finds, once the user said yes to the count
  ([in two steps](mail-client.md#bulk-mcp)).
- The list lines and `message_read` name the tags a message holds; `messages_search` takes
  `tag:`; `filter_schema` gives the new criteria and actions.
- `tag_create(name, colour?)` (gray by default) makes a tag, by the rules and the limit above, and
  answers it with `created`; a name one of the user's tags has, in any case, answers that tag as
  it is, with `created` false. Its description says to make one only when the user asks, and that
  on Gmail it takes over a label of that name.
- A tag is the user's, on every account: an agent limited to some accounts makes it for all of
  them, and on Gmail a label of its name leaves the folder list of an account beyond that limit
  too. No mail changes, and deleting the tag brings the folder back.
- Agents cannot rename or delete tags.

## REST routes

| Route | Body / answer |
| --- | --- |
| `GET /tags` | `[{id, name, colour, keyword, position}]`, in order. |
| `POST /tags` | `{name, colour}` → the tag. `tag_exists` 409, `too_many` 409, `invalid_argument` 400 for a name the rules refuse. |
| `PATCH /tags/{id}` | `{name?, colour?}`. `tag_exists` 409, `invalid_argument` 400. |
| `DELETE /tags/{id}` | `204`; `tag_in_use` 409. |
| `PUT /tags/order` | `{ids: [...]}`, every tag once, else `invalid_order` 400. |
| `POST /messages/tag` | Above. |

`GET /tags` is open to tokens holding `mail_read` or `mail_organize`, and `POST /messages/tag` to
those holding `mail_organize`, as the MCP tools are; over REST, making, renaming, ordering and
deleting tags is the signed-in user's own.
