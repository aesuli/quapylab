"""The project's library of saved model packages."""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from quapylab.domain.actor import ActorContext
from quapylab.persistence.models import Model
from quapylab.services.authorization import AuthorizationError
from quapylab.services.projects import ProjectService


class ModelService:
    def __init__(self) -> None:
        self._projects = ProjectService()

    def list_models(self, session: Session, *, actor: ActorContext, project_id: str) -> list[Model]:
        self._projects.get_project(session, actor=actor, project_id=project_id)
        return list(
            session.scalars(
                select(Model)
                .where(Model.project_id == project_id, Model.deleted_at.is_(None))
                .order_by(Model.name, Model.version.desc())
            )
        )

    def get(self, session: Session, *, actor: ActorContext, model_id: str) -> Model:
        model = session.get(Model, model_id)
        if model is None or model.deleted_at is not None:
            raise AuthorizationError("Resource not found.")
        self._projects.get_project(session, actor=actor, project_id=model.project_id)
        return model

    def delete(self, session: Session, *, actor: ActorContext, model_id: str) -> None:
        """Hide a version from the library. Runs that already used it keep their evidence."""
        model = session.get(Model, model_id)
        if model is None or model.deleted_at is not None:
            raise AuthorizationError("Resource not found.")
        self._projects._project_for_edit(session, actor, model.project_id)
        model.deleted_at = datetime.now(UTC)
