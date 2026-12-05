"""Turn the unused models table into a versioned library of model packages.

Revision ID: 20261201_04
Revises: 20261007_03
Create Date: 2026-12-01
"""

import sqlalchemy as sa
from alembic import op

revision = "20261201_04"
down_revision = "20261007_03"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    columns = {column["name"] for column in inspector.get_columns("models")}
    indexes = {index["name"] for index in inspector.get_indexes("models")}
    with op.batch_alter_table("models") as batch:
        if "version" not in columns:
            batch.add_column(sa.Column("version", sa.Integer(), nullable=False, server_default="1"))
        if "manifest" not in columns:
            batch.add_column(sa.Column("manifest", sa.JSON(), nullable=False, server_default="{}"))
        if "deleted_at" not in columns:
            batch.add_column(sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))
        if "ix_models_deleted_at" not in indexes:
            batch.create_index("ix_models_deleted_at", ["deleted_at"])
        constraints = {item["name"] for item in inspector.get_unique_constraints("models")}
        if "uq_model_version" not in constraints:
            batch.create_unique_constraint("uq_model_version", ["project_id", "name", "version"])


def downgrade() -> None:
    with op.batch_alter_table("models") as batch:
        batch.drop_constraint("uq_model_version", type_="unique")
        batch.drop_index("ix_models_deleted_at")
        batch.drop_column("deleted_at")
        batch.drop_column("manifest")
        batch.drop_column("version")
