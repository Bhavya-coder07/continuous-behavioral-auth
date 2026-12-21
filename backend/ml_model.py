import math
from pathlib import Path
from typing import Any, Dict, List, Optional

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

# Exact numerical feature columns fed into each modality's model.
# Note: click_interval_mean_ms is excluded because most 10s windows have <2 clicks (NaN).
KEYSTROKE_FEATURES: List[str] = [
    "dwell_mean",
    "dwell_std",
    "dd_mean",
    "dd_std",
    "ud_mean",
    "ud_std",
    "typing_rate_kps",
    "key_hesitation_ratio",
]

MOUSE_FEATURES: List[str] = [
    "mouse_total_dist",
    "mouse_speed_mean",
    "mouse_speed_std",
    "mouse_accel_mean",
    "mouse_accel_std",
    "mouse_dir_changes",
    "mouse_pause_count",
    "mouse_pause_mean_ms",
    "click_count",
]

MIN_TRAINING_WINDOWS = 5


def raw_score_to_consistency(raw_score: float, steepness: float = 15.0) -> float:
    """
    Map Isolation Forest's raw decision_function score to a 0-100 scale.
    - raw_score > 0 (inlier)  -> score > 50
    - raw_score == 0          -> score == 50
    - raw_score < 0 (outlier) -> score < 50
    Note: This is a normalized anomaly score, NOT a calibrated probability.
    """
    clipped = max(min(raw_score * steepness, 20.0), -20.0)
    score = 100.0 / (1.0 + math.exp(-clipped))
    return round(score, 2)


class BehavioralAnomalyDetector:
    """Trains and runs separate Isolation Forest models for keystroke and mouse data."""

    def __init__(self, contamination: float = 0.05, random_state: int = 42):
        self.contamination = contamination
        self.random_state = random_state
        self.key_model: Optional[Pipeline] = None
        self.mouse_model: Optional[Pipeline] = None
        self.key_train_count: int = 0
        self.mouse_train_count: int = 0

    def _build_pipeline(self) -> Pipeline:
        """Standardize features, then fit an Isolation Forest."""
        return Pipeline([
            ("scaler", StandardScaler()),
            (
                "model",
                IsolationForest(
                    n_estimators=100,
                    contamination=self.contamination,
                    random_state=self.random_state,
                ),
            ),
        ])

    def fit(self, enrollment_df: pd.DataFrame) -> Dict[str, Any]:
        """Train keyboard and mouse models on one user's enrollment feature rows."""
        key_df = enrollment_df[enrollment_df["key_active"] == True][KEYSTROKE_FEATURES].dropna()
        mouse_df = enrollment_df[enrollment_df["mouse_active"] == True][MOUSE_FEATURES].dropna()

        self.key_train_count = len(key_df)
        self.mouse_train_count = len(mouse_df)

        if self.key_train_count >= MIN_TRAINING_WINDOWS:
            self.key_model = self._build_pipeline()
            self.key_model.fit(key_df)
        else:
            self.key_model = None

        if self.mouse_train_count >= MIN_TRAINING_WINDOWS:
            self.mouse_model = self._build_pipeline()
            self.mouse_model.fit(mouse_df)
        else:
            self.mouse_model = None

        return {
            "key_model_trained": self.key_model is not None,
            "key_train_windows": self.key_train_count,
            "mouse_model_trained": self.mouse_model is not None,
            "mouse_train_windows": self.mouse_train_count,
        }

    def score_window(self, feature_row: Dict[str, Any]) -> Dict[str, Any]:
        """Score a single extracted feature dictionary (used both offline and live in FastAPI)."""
        key_raw: Optional[float] = None
        key_score: Optional[float] = None
        key_flagged: Optional[bool] = None

        mouse_raw: Optional[float] = None
        mouse_score: Optional[float] = None
        mouse_flagged: Optional[bool] = None

        # Score keyboard if active and model exists
        if feature_row.get("key_active") and self.key_model is not None:
            values = [feature_row.get(col) for col in KEYSTROKE_FEATURES]
            if all(v is not None and not pd.isna(v) for v in values):
                x_key = pd.DataFrame([values], columns=KEYSTROKE_FEATURES)
                key_raw = round(float(self.key_model.decision_function(x_key)[0]), 4)
                key_score = raw_score_to_consistency(key_raw)
                key_flagged = key_raw < 0.0

        # Score mouse if active and model exists
        if feature_row.get("mouse_active") and self.mouse_model is not None:
            values = [feature_row.get(col) for col in MOUSE_FEATURES]
            if all(v is not None and not pd.isna(v) for v in values):
                x_mouse = pd.DataFrame([values], columns=MOUSE_FEATURES)
                mouse_raw = round(float(self.mouse_model.decision_function(x_mouse)[0]), 4)
                mouse_score = raw_score_to_consistency(mouse_raw)
                mouse_flagged = mouse_raw < 0.0

        # Combine active behavioral modalities dynamically (60% keyboard, 40% mouse when both active)
        if key_score is not None and mouse_score is not None:
            combined_score = round(0.6 * key_score + 0.4 * mouse_score, 2)
            active_modalities = "keyboard+mouse"
        elif key_score is not None:
            combined_score = key_score
            active_modalities = "keyboard_only"
        elif mouse_score is not None:
            combined_score = mouse_score
            active_modalities = "mouse_only"
        else:
            combined_score = None
            active_modalities = "inactive"

        return {
            "active_modalities": active_modalities,
            "key_raw_score": key_raw,
            "key_consistency": key_score,
            "key_anomalous": key_flagged,
            "mouse_raw_score": mouse_raw,
            "mouse_consistency": mouse_score,
            "mouse_anomalous": mouse_flagged,
            "behavioral_score": combined_score,
        }

    def save(self, model_path: Path) -> None:
        """Persist trained models to disk so FastAPI can reload them."""
        model_path.parent.mkdir(parents=True, exist_ok=True)
        joblib.dump(self, model_path)

    @classmethod
    def load(cls, model_path: Path) -> "BehavioralAnomalyDetector":
        """Load a previously saved detector from disk."""
        return joblib.load(model_path)


def _summarize_session(detector: BehavioralAnomalyDetector, df: pd.DataFrame, label: str) -> None:
    """Print clean evaluation stats for a subset of windows."""
    results = [detector.score_window(row) for row in df.to_dict(orient="records")]
    res_df = pd.DataFrame(results)

    key_scores = res_df["key_consistency"].dropna()
    mouse_scores = res_df["mouse_consistency"].dropna()
    comb_scores = res_df["behavioral_score"].dropna()

    key_flags = int(res_df["key_anomalous"].fillna(False).sum())
    mouse_flags = int(res_df["mouse_anomalous"].fillna(False).sum())
    comb_flags = int((comb_scores < 50.0).sum())

    print(f"\n=== {label} ({len(df)} windows) ===")
    if len(key_scores):
        print(
            f"  Keyboard : mean={key_scores.mean():.1f}, min={key_scores.min():.1f}, "
            f"max={key_scores.max():.1f} | flagged (<50): {key_flags}/{len(key_scores)}"
        )
    if len(mouse_scores):
        print(
            f"  Mouse    : mean={mouse_scores.mean():.1f}, min={mouse_scores.min():.1f}, "
            f"max={mouse_scores.max():.1f} | flagged (<50): {mouse_flags}/{len(mouse_scores)}"
        )
    if len(comb_scores):
        print(
            f"  Combined : mean={comb_scores.mean():.1f}, min={comb_scores.min():.1f}, "
            f"max={comb_scores.max():.1f} | flagged (<50): {comb_flags}/{len(comb_scores)}"
        )


if __name__ == "__main__":
    base_dir = Path(__file__).resolve().parent.parent
    features_path = base_dir / "data" / "features.csv"
    model_path = base_dir / "data" / "models" / "P01_behavioral.joblib"

    if not features_path.exists():
        print(f"Missing {features_path}. Run `python backend/feature_extractor.py` first.")
        raise SystemExit(1)

    df = pd.read_csv(features_path)
    enroll_df = df[(df["participant_id"] == "P01") & (df["phase"] == "enrollment")]
    genuine_df = df[(df["participant_id"] == "P01") & (df["phase"] == "exam")]
    impostor_df = df[(df["participant_id"] == "IMP01") & (df["phase"] == "exam")]

    detector = BehavioralAnomalyDetector(contamination=0.05, random_state=42)
    summary = detector.fit(enroll_df)
    detector.save(model_path)

    print("Trained Isolation Forest on P01 enrollment:")
    print(f"  Keyboard windows used : {summary['key_train_windows']}")
    print(f"  Mouse windows used    : {summary['mouse_train_windows']}")
    print(f"  Model saved to        : {model_path}")

    _summarize_session(detector, genuine_df, "P01 Exam (Genuine User)")
    if len(impostor_df):
        _summarize_session(detector, impostor_df, "IMP01 Exam (Impostor Sanity Check)")