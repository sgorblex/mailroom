"""How the web looks to a user, the same on every device. Choices of one device alone (pane
widths, a collapsed folder pane) stay in that browser.

The user's row keeps only the choices they made, so a later change of a default reaches whoever
never chose; reading fills the rest, and a stored choice that is no longer an option (one since
removed) reads as that choice's default rather than failing.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal, get_args

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    ValidationError,
    model_validator,
)

Theme = Literal["system", "light", "dark"]
Accent = Literal["default", "blue", "violet", "green", "terracotta", "rose"]
Density = Literal["comfortable", "compact", "one_line"]
TextSize = Literal["small", "default", "large"]
ReadingPane = Literal["right", "below", "off"]
Home = Literal["all_inboxes", "mail", "filters", "accounts", "activity"]
"""``mail``: the account last shown on the device."""
SwipeAction = Literal[
    "none", "archive", "trash", "read", "star", "handled", "move", "snooze", "menu"
]
"""``move`` and ``snooze`` open their picker for the row; ``menu`` shows the row's actions
(``RowActions``)."""
RowAction = Literal[
    "star",
    "handled",
    "read",
    "reply",
    "forward",
    "archive",
    "report_spam",
    "trash",
    "move",
    "snooze",
    "mute",
]

QuickAction = Literal[
    "unsubscribe",
    "archive",
    "trash",
    "star",
    "read",
    "move",
    "report_spam",
    "handled",
    "snooze",
    "mute",
    "tag",
]
"""The actions on messages the open message's bar, the selection's bar and a row's buttons show,
in one order; each shows those it can do."""


def _each_once[A: str](actions: list[A]) -> list[A]:
    if len(set(actions)) != len(actions):
        msg = "Choose each action once."
        raise ValueError(msg)
    return actions


def _without_retired(actions: object) -> object:
    """``actions`` without *Move to another account*, a quick action until *Move to* took it in:
    stored orders name it, and so does a web page opened before the change."""
    if isinstance(actions, list):
        return [action for action in actions if action != "move_to_account"]
    return actions


RowActions = Annotated[list[RowAction], Field(max_length=3), AfterValidator(_each_once)]
TouchRowActions = Annotated[list[RowAction], Field(max_length=2), AfterValidator(_each_once)]
QuickActions = Annotated[
    list[QuickAction], AfterValidator(_each_once), BeforeValidator(_without_retired)
]


class Appearance(BaseModel):
    """Every choice, each with its default."""

    model_config = ConfigDict(extra="forbid")

    theme: Theme = "system"
    accent: Accent = "default"
    density: Density = "comfortable"
    text_size: TextSize = "default"
    reading_pane: ReadingPane = "right"
    home: Home = "all_inboxes"
    """The page the web opens on (another where the instance does not offer it)."""
    swipe_left: SwipeAction = "trash"
    """What a message list row does when swiped left on a touch screen."""
    swipe_right: SwipeAction = "archive"
    row_actions: RowActions = ["star", "handled"]
    """The actions a message list row shows; none when empty."""
    touch_row_actions: TouchRowActions = ["handled"]
    """The actions always on show at a message list row's end on a touch screen; none when empty."""
    quick_actions: QuickActions = list(get_args(QuickAction))
    """The order of the quick actions; the web puts one left out where the default has it."""
    single_key_shortcuts: StrictBool = True
    """Whether the web's shortcuts of one character alone work (WCAG 2.1.4)."""


class AppearanceChange(BaseModel):
    """Some of the choices, at least one; the others stay as they are."""

    model_config = ConfigDict(extra="forbid")

    theme: Theme | None = None
    accent: Accent | None = None
    density: Density | None = None
    text_size: TextSize | None = None
    reading_pane: ReadingPane | None = None
    home: Home | None = None
    swipe_left: SwipeAction | None = None
    swipe_right: SwipeAction | None = None
    row_actions: RowActions | None = None
    touch_row_actions: TouchRowActions | None = None
    quick_actions: QuickActions | None = None
    single_key_shortcuts: StrictBool | None = None

    @model_validator(mode="after")
    def _some_choice(self) -> AppearanceChange:
        if not self.chosen():
            msg = "Change at least one choice."
            raise ValueError(msg)
        return self

    def chosen(self) -> dict[str, Any]:
        """The choices this change makes."""
        return self.model_dump(exclude_none=True)


def valid_choices(stored: dict[str, Any]) -> dict[str, Any]:
    """The choices of ``stored`` that are still options; a key no choice has is dropped too."""
    kept: dict[str, Any] = {}
    for name, value in stored.items():
        if name not in Appearance.model_fields:
            continue
        try:
            Appearance.model_validate({name: value})
        except ValidationError:
            continue
        kept[name] = value
    return kept


def appearance_of(stored: dict[str, Any]) -> Appearance:
    """``stored``'s choices over the defaults, each that is no longer an option left to its
    default."""
    return Appearance.model_validate(valid_choices(stored))
