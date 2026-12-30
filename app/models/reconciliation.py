"""
Reconciliation (Section 14, Module 3) and Impact Analysis (Section 21,
Module 9) data contracts.
"""

from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, Field

from app.models.graph import Confidence


class RiskLevel(str, Enum):
    LOW = "LOW"
    MEDIUM = "MEDIUM"
    HIGH = "HIGH"


class AffectedNode(BaseModel):
    id: str
    name: str
    type: str
    depth: int


class ImpactResult(BaseModel):
    target_node_id: str
    affected_measure_ids: list[str] = Field(default_factory=list)
    affected_visual_ids: list[str] = Field(default_factory=list)
    affected_report_ids: list[str] = Field(default_factory=list)
    affected: list[AffectedNode] = Field(default_factory=list)
    joins: list[str] = Field(default_factory=list)  # relationships that use this column / table
    maybe_affected: list[AffectedNode] = Field(default_factory=list)  # objects that combine fields across those joins
    risk: RiskLevel = RiskLevel.LOW
    confidence: Confidence = Confidence.VERIFIED
    explanation: str = ""
