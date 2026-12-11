"""How the instance is doing, for its admins (``mailroom.instance_health``)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING

from fastapi import APIRouter, Depends, Request

from mailroom.api.deps import DbSession, require_admin
from mailroom.instance_health import InstanceHealth, instance_health

if TYPE_CHECKING:
    from mailroom.config.features import Features

instance_health_router = APIRouter(prefix="/admin/health", dependencies=[Depends(require_admin)])


@instance_health_router.get("")
def health(request: Request, db: DbSession) -> InstanceHealth:
    features: Features = request.app.state.features
    return instance_health(db, features, datetime.now(UTC))
