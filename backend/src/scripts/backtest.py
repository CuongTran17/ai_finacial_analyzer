#!/usr/bin/env python3
"""Backtest Trading-R1/Qwen3.5-2B on historical market data.

This script replays a historical window from market_data.csv, builds the same
kind of prompt used by the local Trading-R1 inference flow, sends each daily
prompt to the FastAPI model endpoint, and computes the paper-style metrics:
Cumulative Return (CR), Sharpe Ratio (SR), Hit Rate (HR), and Maximum Drawdown
(MDD).

Default evaluation window:
    - Start: 2024-07-01
    - End:   2024-07-31
    - Symbols: AAPL, TSLA, MSFT, GOOGL

Usage examples:
  python backend/src/scripts/backtest.py
  python backend/src/scripts/backtest.py --symbols AAPL,MSFT --max-days 20
  python backend/src/scripts/backtest.py --api-url http://localhost:8000/api/analyze
"""

from __future__ import annotations

import asyncio
import argparse
import hashlib
import json
import math
import os
from collections import defaultdict
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple

import numpy as np
import pandas as pd
import aiohttp
import requests
from urllib3.exceptions import InsecureRequestWarning

requests.packages.urllib3.disable_warnings(category=InsecureRequestWarning)


ROOT_DIR = Path(__file__).resolve().parents[3]
DEFAULT_INPUT_FILE = ROOT_DIR / "market_data.csv"
DEFAULT_BACKTEST_DATA_FILE = Path(__file__).with_name("backtest_market_data.csv")
DEFAULT_CACHE_FILE = Path(__file__).with_name("backtest_cache.json")
DEFAULT_OUTPUT_FILE = Path(__file__).with_name("backtest_trades.csv")
DEFAULT_SUMMARY_FILE = Path(__file__).with_name("backtest_summary.csv")
DEFAULT_SYMBOLS = ["AAPL", "TSLA", "MSFT", "GOOGL"]
DEFAULT_START_DATE = "2024-07-01"
DEFAULT_END_DATE = "2024-07-31"
WINDOW_SIZE = 15
REQUEST_TIMEOUT = 180
DEFAULT_API_CONCURRENCY = 8
MAX_API_RETRIES = 3
MAX_NEWS_HEADLINES = 2
MAX_HEADLINE_CHARS = 180
CSV_MAX_NEWS_PER_DAY = 1
DEFAULT_SLIPPAGE_AND_FEE = 0.001
YAHOO_FINANCE_URL = "https://query1.finance.yahoo.com"
FALLBACK_NEWS_HEADLINE = "No recent news available"
REQUEST_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json,text/plain,*/*",
    "Accept-Language": "en-US,en;q=0.9",
}

SYMBOL_META = {
    "AAPL": {"company_name": "Apple Inc.", "sector": "Technology", "industry": "Consumer Electronics"},
    "TSLA": {"company_name": "Tesla, Inc.", "sector": "Consumer Cyclical", "industry": "Automotive"},
    "MSFT": {"company_name": "Microsoft Corporation", "sector": "Technology", "industry": "Software"},
    "GOOGL": {"company_name": "Alphabet Inc.", "sector": "Communication Services", "industry": "Internet Services"},
}


# -----------------------------------------------------------------------------
# Environment helpers
# -----------------------------------------------------------------------------

def load_dotenv_file(path: Path) -> None:
    """Very small .env reader so the script works without python-dotenv."""
    if not path.exists():
        return

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue

        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if not key:
            continue

        if (value.startswith('"') and value.endswith('"')) or (
            value.startswith("'") and value.endswith("'")
        ):
            value = value[1:-1]

        os.environ.setdefault(key, value)


def load_workspace_env() -> None:
    """Load workspace .env and common nested env file if present."""
    load_dotenv_file(ROOT_DIR / ".env")
    load_dotenv_file(Path(__file__).with_name(".env"))


def resolve_api_url(cli_value: str) -> str:
    """Resolve the Trading-R1 API URL from CLI args or environment variables."""
    cli_value = (cli_value or "").strip()
    if cli_value:
        return cli_value

    for key in ("COLAB_API_URL", "KAGGLE_API_URL", "PUBLIC_API_URL"):
        value = os.environ.get(key, "").strip()
        if value:
            return value.rstrip("/") + "/api/analyze"

    return "http://localhost:8000/api/analyze"


# -----------------------------------------------------------------------------
# Numeric helpers
# -----------------------------------------------------------------------------

def safe_float(value, default: Optional[float] = None) -> Optional[float]:
    try:
        number = float(value)
    except Exception:
        return default
    return number if math.isfinite(number) else default


def forward_fill(values: Iterable[float]) -> List[float]:
    filled: List[float] = []
    last_valid: Optional[float] = None
    values_list = list(values)

    for item in values_list:
        number = safe_float(item)
        if number is not None:
            last_valid = number
            filled.append(number)
        else:
            filled.append(last_valid)

    if filled and filled[0] is None:
        first_valid = next((v for v in filled if v is not None), 0.0)
        for index, value in enumerate(filled):
            if value is None:
                filled[index] = first_valid
            else:
                break

    return [float(v) if v is not None else 0.0 for v in filled]


def calculate_sma(prices: List[float], period: int) -> Optional[float]:
    if not prices:
        return None
    effective_period = min(period, len(prices))
    window = prices[-effective_period:]
    return float(sum(window) / effective_period)


def calculate_ema(prices: List[float], period: int) -> Optional[float]:
    if not prices:
        return None
    effective_period = min(period, len(prices))
    if effective_period <= 0:
        return None

    alpha = 2 / (effective_period + 1)
    ema = sum(prices[:effective_period]) / effective_period
    for price in prices[effective_period:]:
        ema = price * alpha + ema * (1 - alpha)
    return float(ema)


def calculate_rsi(prices: List[float], period: int = 14) -> Optional[float]:
    if len(prices) < 2:
        return None

    effective_period = min(period, len(prices) - 1)
    if effective_period < 3:
        return 50.0

    gains = 0.0
    losses = 0.0
    for index in range(len(prices) - effective_period, len(prices)):
        change = prices[index] - prices[index - 1]
        if change > 0:
            gains += change
        else:
            losses -= change

    avg_gain = gains / effective_period
    avg_loss = losses / effective_period
    if avg_loss == 0:
        return 100.0
    rs = avg_gain / avg_loss
    return float(100 - 100 / (1 + rs))


def calculate_log_returns(prices: List[float]) -> List[float]:
    if len(prices) < 2:
        return []

    returns: List[float] = []
    for index in range(1, len(prices)):
        prev = prices[index - 1]
        current = prices[index]
        if prev > 0 and current > 0:
            returns.append(float(math.log(current / prev)))
    return returns


def calculate_volatility(prices: List[float], period: int = 20) -> Optional[float]:
    log_returns = calculate_log_returns(prices)
    if len(log_returns) < 5:
        return 0.25

    recent = log_returns[-min(period, len(log_returns)) :]
    if len(recent) < 2:
        return 0.25

    std = float(np.std(recent, ddof=1))
    if not math.isfinite(std):
        return 0.25
    return std * math.sqrt(252)


def calculate_trailing_return(prices: List[float], horizon: int) -> Optional[float]:
    if len(prices) <= horizon:
        return None
    start = prices[-1 - horizon]
    end = prices[-1]
    if start <= 0:
        return None
    return float((end - start) / start)


def calculate_historical_forward_signals(
    prices: List[float], horizons: Tuple[int, int] = (3, 7), vol_period: int = 15
) -> Dict[int, float]:
    """Mirror the risk-adjusted historical signal idea used in the backend.

    This uses only data available up to the current date, so it is safe for
    backtesting.
    """
    parsed = [p for p in prices if p is not None and p > 0]
    if len(parsed) < vol_period + max(horizons) + 2:
        return {}

    signals: Dict[int, float] = {}
    for horizon in horizons:
        ratios: List[float] = []
        for t in range(vol_period, len(parsed) - horizon):
            window = parsed[: t + 1]
            vol = calculate_volatility(window, min(vol_period, len(window) - 1))
            start = parsed[t]
            end = parsed[t + horizon]
            if not vol or start <= 0 or end <= 0:
                continue
            forward_ret = (end - start) / start
            ratios.append(float(forward_ret / vol))

        if ratios:
            signals[horizon] = float(sum(ratios) / len(ratios))

    return signals


def parse_headlines(raw_value: str, max_items: int = MAX_NEWS_HEADLINES) -> List[str]:
    if not raw_value:
        return []

    items = []
    for piece in str(raw_value).split(" | "):
        headline = piece.strip().replace("\n", " ")
        if not headline:
            continue
        if len(headline) > MAX_HEADLINE_CHARS:
            headline = headline[:MAX_HEADLINE_CHARS].rstrip() + "..."
        if headline not in items:
            items.append(headline)
        if len(items) >= max_items:
            break
    return items


def to_unix_seconds(date_value: pd.Timestamp) -> int:
    return int(pd.Timestamp(date_value).timestamp())


def normalize_candle(timestamp: int, quote: dict, index: int) -> Optional[dict]:
    open_price = safe_float(quote.get("open", [None])[index])
    high_price = safe_float(quote.get("high", [None])[index])
    low_price = safe_float(quote.get("low", [None])[index])
    close_price = safe_float(quote.get("close", [None])[index])
    volume = safe_float(quote.get("volume", [None])[index], 0)

    if None in (open_price, high_price, low_price, close_price) or volume is None:
        return None

    return {
        "data_date": pd.to_datetime(timestamp, unit="s").date().isoformat(),
        "open_price": float(open_price),
        "high_price": float(high_price),
        "low_price": float(low_price),
        "close_price": float(close_price),
        "volume": int(max(0, round(volume))),
    }


def fetch_yahoo_history(symbol: str, start_date: pd.Timestamp, end_date: pd.Timestamp) -> List[dict]:
    response = requests.get(
        f"{YAHOO_FINANCE_URL}/v8/finance/chart/{symbol}",
        params={
            "period1": to_unix_seconds(start_date),
            "period2": to_unix_seconds(end_date),
            "interval": "1d",
            "includePrePost": "false",
            "events": "div,splits",
        },
        headers=REQUEST_HEADERS,
        timeout=30,
    )
    response.raise_for_status()

    result = response.json().get("chart", {}).get("result", [])
    if not result:
        return []

    chart = result[0]
    timestamps = chart.get("timestamp") or []
    quote = (chart.get("indicators", {}) or {}).get("quote", [{}])[0] or {}
    rows = []
    for idx, timestamp in enumerate(timestamps):
        candle = normalize_candle(timestamp, quote, idx)
        if candle:
            rows.append(candle)
    return rows


def load_fallback_news_frame(path: Path) -> pd.DataFrame:
    """Load fallback news source from a CSV that already has news_headlines."""
    if not path.exists():
        return pd.DataFrame()

    try:
        frame = pd.read_csv(path, parse_dates=["data_date"])
    except Exception:
        return pd.DataFrame()

    required = {"symbol", "data_date", "news_headlines"}
    if not required.issubset(frame.columns):
        return pd.DataFrame()

    frame = frame[list(required)].copy()
    frame["symbol"] = frame["symbol"].astype(str).str.upper()
    frame["data_date"] = pd.to_datetime(frame["data_date"], errors="coerce")
    frame = frame.dropna(subset=["data_date"])
    frame["news_headlines"] = frame["news_headlines"].fillna("").astype(str)
    frame = frame[frame["news_headlines"].str.strip() != ""]
    return frame


def build_fallback_news_lookup(
    fallback_frame: pd.DataFrame,
    symbol: str,
    start_date: pd.Timestamp,
    end_date: pd.Timestamp,
) -> Dict[pd.Timestamp, List[str]]:
    """Build date->headlines lookup from existing CSV news for a symbol/date window."""
    if fallback_frame.empty:
        return {}

    symbol_upper = symbol.upper()
    start_norm = pd.Timestamp(start_date).normalize()
    end_norm = pd.Timestamp(end_date).normalize()

    rows = fallback_frame[
        (fallback_frame["symbol"] == symbol_upper)
        & (fallback_frame["data_date"] >= start_norm)
        & (fallback_frame["data_date"] <= end_norm)
    ]
    if rows.empty:
        return {}

    lookup: Dict[pd.Timestamp, List[str]] = {}
    for _, row in rows.iterrows():
        row_date = pd.Timestamp(row["data_date"]).normalize()
        parsed = parse_headlines(row.get("news_headlines", ""), max_items=CSV_MAX_NEWS_PER_DAY)
        if parsed:
            lookup[row_date] = parsed
    return lookup


def build_backtest_dataset(
    symbols: List[str],
    start_date: pd.Timestamp,
    end_date: pd.Timestamp,
    output_file: Path,
    news_source_file: Optional[Path] = None,
) -> pd.DataFrame:
    fetch_start = start_date - pd.Timedelta(days=max(WINDOW_SIZE * 8, 180))
    fetch_end = end_date + pd.Timedelta(days=1)
    rows = []
    fallback_news_frame = load_fallback_news_frame(news_source_file) if news_source_file else pd.DataFrame()

    print("\nFetching dedicated backtest dataset from Yahoo Finance...")
    print(f"  Fetch window: {fetch_start.date()} -> {fetch_end.date()}")
    if news_source_file:
        print(f"  CSV news source: {news_source_file}")
    else:
        print("  CSV news source: not provided")

    for symbol in symbols:
        meta = SYMBOL_META.get(symbol, {"company_name": symbol, "sector": "N/A", "industry": "N/A"})
        print(f"  - {symbol}: downloading history...")
        candles = fetch_yahoo_history(symbol, fetch_start, fetch_end)
        if not candles:
            print(f"    [WARN] No Yahoo candles returned for {symbol}.")
            continue

        news_lookup = build_fallback_news_lookup(fallback_news_frame, symbol, fetch_start, fetch_end)
        used_fallback_placeholder = 0
        if news_lookup:
            print(f"    CSV news days found: {len(news_lookup)}")

        for candle in candles:
            candle_date = pd.Timestamp(candle["data_date"])
            candle_key = candle_date.normalize()
            headlines = news_lookup.get(candle_key, [])
            if not headlines:
                headlines = [FALLBACK_NEWS_HEADLINE]
                used_fallback_placeholder += 1
            rows.append(
                {
                    "symbol": symbol,
                    "company_name": meta["company_name"],
                    "sector": meta["sector"],
                    "industry": meta["industry"],
                    "data_date": candle["data_date"],
                    "open_price": candle["open_price"],
                    "high_price": candle["high_price"],
                    "low_price": candle["low_price"],
                    "close_price": candle["close_price"],
                    "volume": candle["volume"],
                    "news_headlines": " | ".join(headlines),
                }
            )

        print(f"    stored {len(candles)} rows")
        if used_fallback_placeholder:
            print(f"    fallback placeholder headlines used for {used_fallback_placeholder} rows")
        else:
            print(f"    fallback placeholder headlines used for 0 rows")

    if not rows:
        raise RuntimeError("Yahoo Finance fetch returned no rows for any symbol.")

    dataset = pd.DataFrame(rows)
    dataset["data_date"] = pd.to_datetime(dataset["data_date"], errors="coerce")
    dataset = dataset.dropna(subset=["data_date"]).sort_values(["symbol", "data_date"]).reset_index(drop=True)

    output_file.parent.mkdir(parents=True, exist_ok=True)
    dataset.to_csv(output_file, index=False)
    print(f"  Saved dedicated backtest CSV: {output_file}")
    return dataset


# -----------------------------------------------------------------------------
# Prompt building
# -----------------------------------------------------------------------------

def build_user_prompt(symbol_df: pd.DataFrame, center_idx: int) -> str:
    start = max(0, center_idx - WINDOW_SIZE + 1)
    window = symbol_df.iloc[start : center_idx + 1].copy()
    prices = forward_fill(window["close_price"].tolist())
    latest = window.iloc[-1]

    latest_close = float(prices[-1])
    price_min = float(min(prices))
    price_max = float(max(prices))
    sma7 = calculate_sma(prices, 7)
    ema21 = calculate_ema(prices, 21)
    rsi = calculate_rsi(prices)
    vol = calculate_volatility(prices, 20)
    ema12 = calculate_ema(prices, 12)
    ema26 = calculate_ema(prices, 26)
    macd_value = None if ema12 is None or ema26 is None else ema12 - ema26

    trailing3 = calculate_trailing_return(prices, 3)
    trailing7 = calculate_trailing_return(prices, 7)
    vol_safe = max(vol or 0.25, 0.001)
    sharpe_like3 = trailing3 / vol_safe if trailing3 is not None else None
    sharpe_like7 = trailing7 / vol_safe if trailing7 is not None else None
    hist_signals = calculate_historical_forward_signals(prices, (3, 7), 15)

    sma7_pos = "ABOVE" if sma7 is not None and latest_close > sma7 else "BELOW"
    trend = "UPTREND" if ema21 is not None and latest_close > ema21 else "DOWNTREND"
    momentum = "OVERBOUGHT" if rsi is not None and rsi > 70 else "OVERSOLD" if rsi is not None and rsi < 30 else "NEUTRAL"

    volume = safe_float(latest.get("volume"), 0) or 0
    company_name = str(latest.get("company_name") or "N/A")
    sector = str(latest.get("sector") or "N/A")
    industry = str(latest.get("industry") or "N/A")
    news_items = parse_headlines(latest.get("news_headlines") or "")
    news_block = "\n".join([f'- "{headline}"' for headline in news_items]) or "- No recent news available"

    technical_lines = [
        "=== TECHNICAL ANALYSIS ===",
        f"Symbol: {latest['symbol']}",
        f"Latest Close: ${latest_close:.2f}",
        f"Range ({len(window)}D): ${price_min:.2f} - ${price_max:.2f}",
        "",
        "Key Metrics:",
        f"- SMA 7 (weekly): ${sma7:.2f} (Close {sma7_pos})" if sma7 is not None else "- SMA 7 (weekly): N/A",
        f"- EMA 21 (monthly): ${ema21:.2f} (Trend: {trend})" if ema21 is not None else "- EMA 21 (monthly): N/A",
        f"- RSI (14): {rsi:.2f} ({momentum})" if rsi is not None else "- RSI (14): N/A",
        f"- MACD (12/26): {macd_value:.4f}" if macd_value is not None else "- MACD (12/26): N/A",
        f"- Volume: {int(volume):,} units" if volume else "- Volume: N/A",
        "",
        "Risk-Aware Metrics:",
        f"- 20D Volatility (annualized): {vol * 100:.2f}%" if vol is not None else "- 20D Volatility (annualized): N/A",
        f"- Trailing Return 3D / Vol20: {sharpe_like3:.4f}" if sharpe_like3 is not None else "- Trailing Return 3D / Vol20: N/A",
        f"- Trailing Return 7D / Vol20: {sharpe_like7:.4f}" if sharpe_like7 is not None else "- Trailing Return 7D / Vol20: N/A",
        "",
        "Historical Forward Risk-Adjusted Signals (avg):",
        f"- Fwd 3D / Vol20: {hist_signals[3]:.4f}" if 3 in hist_signals else "- Fwd 3D / Vol20: N/A",
        f"- Fwd 7D / Vol20: {hist_signals[7]:.4f}" if 7 in hist_signals else "- Fwd 7D / Vol20: N/A",
    ]

    fundamental_block = "\n".join(
        [
            "=== FUNDAMENTAL INFO ===",
            "Market Cap: N/A",
            f"Sector: {sector}",
            f"Industry: {industry}",
        ]
    )

    news_block = "\n".join(["=== RECENT NEWS SENTIMENT ===", news_block])

    prompt = "\n".join(
        technical_lines
        + [
            "",
            news_block,
            "",
            fundamental_block,
        ]
    )

    # Keep the prompt close to the backend call style: a plain market context block.
    return prompt.replace("\n\n\n", "\n\n")


# -----------------------------------------------------------------------------
# API response parsing
# -----------------------------------------------------------------------------

def normalize_text_for_match(value: str = "") -> str:
    return (
        str(value)
        .normalize("NFD")
        if hasattr(str(value), "normalize")
        else str(value)
    )


def normalize_decision(raw_decision: str = "") -> str:
    text = str(raw_decision).strip().lower()
    if not text:
        return "Hold"

    # Normalize Vietnamese accents without depending on locale.
    text = (
        text.replace("đ", "d")
        .replace("á", "a")
        .replace("à", "a")
        .replace("ả", "a")
        .replace("ã", "a")
        .replace("ạ", "a")
    )

    if "strong sell" in text or "ban manh" in text:
        return "Strong Sell"
    if "strong buy" in text or "mua manh" in text:
        return "Strong Buy"
    if any(token in text for token in ["sell", "ban", "close", "dong cua"]):
        return "Sell"
    if "buy" in text or "mua" in text:
        return "Buy"
    if any(token in text for token in ["hold", "giu", "quan sat"]):
        return "Hold"
    return "Hold"


def extract_response_fields(payload: dict) -> Tuple[str, float, str]:
    decision = payload.get("decision") or payload.get("final_decision") or "Hold"
    confidence = payload.get("confidence")
    if confidence is None:
        confidence = payload.get("confidence_score")
    if confidence is None:
        confidence = 50
    raw_response = payload.get("raw_response") or payload.get("thinking") or ""

    try:
        confidence = float(confidence)
    except Exception:
        confidence = 50.0

    if confidence <= 1:
        confidence *= 100
    confidence = max(0, min(100, round(confidence)))

    if not decision or decision == "Hold":
        # Fallback to parsing the raw text when the API did not return a clean decision.
        import re

        match = re.search(
            r"(?:FINAL\s*DECISION|RECOMMENDATION|KHUY\s*NGHI|KHUYEN\s*NGHI|QUYET\s*DINH(?:\s*CUOI\s*CUNG)?)\s*[:\-]?\s*([^\n\r<]+)",
            raw_response,
            re.IGNORECASE,
        )
        if match:
            decision = normalize_decision(match.group(1))

    return normalize_decision(decision), confidence, raw_response


# -----------------------------------------------------------------------------
# Backtest calculations
# -----------------------------------------------------------------------------

POSITION_MAP = {
    "Strong Buy": 2,
    "Buy": 1,
    "Hold": 0,
    "Sell": -1,
    "Strong Sell": -2,
}


@dataclass
class TradeRow:
    symbol: str
    data_date: str
    next_date: str
    close_price: float
    next_close_price: float
    forward_return: float
    decision: str
    intensity: float
    target_intensity: float
    previous_intensity: float
    position_change: float
    confidence: int
    gross_strategy_return: float
    transaction_cost_return: float
    strategy_return: float
    prompt_hash: str
    raw_response: str


@dataclass
class MetricSummary:
    symbol: str
    trades: int
    hit_rate: float
    cumulative_return: float
    sharpe_ratio: float
    max_drawdown: float
    avg_confidence: float


def equity_and_drawdown(strategy_returns: List[float]) -> Tuple[float, float, List[float]]:
    if not strategy_returns:
        return 0.0, 0.0, []

    equity_curve = [1.0]
    peak = 1.0
    drawdowns = []
    for daily_ret in strategy_returns:
        equity_curve.append(equity_curve[-1] * (1 + daily_ret))
        peak = max(peak, equity_curve[-1])
        drawdown = equity_curve[-1] / peak - 1
        drawdowns.append(drawdown)

    cumulative_return = equity_curve[-1] - 1
    max_drawdown = min(drawdowns) if drawdowns else 0.0
    return cumulative_return, max_drawdown, equity_curve


def sharpe_ratio(strategy_returns: List[float]) -> float:
    if len(strategy_returns) < 2:
        return 0.0
    arr = np.array(strategy_returns, dtype=float)
    std = arr.std(ddof=1)
    if std <= 0 or not math.isfinite(std):
        return 0.0
    return float((arr.mean() / std) * math.sqrt(252))


def hit_rate(trades: List[TradeRow]) -> float:
    active_trades = [row for row in trades if row.intensity != 0]
    if not active_trades:
        return 0.0
    wins = [1 for row in active_trades if row.strategy_return > 0]
    return float(len(wins) / len(active_trades) * 100)


def resolve_target_intensity(decision: str, mapped_intensity: float, previous_intensity: float) -> float:
    """Keep position on Hold; otherwise apply the model's target exposure."""
    if decision == "Hold":
        return float(previous_intensity)
    return float(mapped_intensity)


# -----------------------------------------------------------------------------
# Model call and caching
# -----------------------------------------------------------------------------

def load_cache(cache_file: Path) -> Dict[str, dict]:
    if not cache_file.exists():
        return {}
    try:
        return json.loads(cache_file.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_cache(cache_file: Path, cache: Dict[str, dict]) -> None:
    cache_file.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")


def prompt_hash(prompt: str, symbol: str, data_date: str, max_tokens: int) -> str:
    digest = hashlib.sha256()
    digest.update(symbol.encode("utf-8"))
    digest.update(b"|")
    digest.update(data_date.encode("utf-8"))
    digest.update(b"|")
    digest.update(str(max_tokens).encode("utf-8"))
    digest.update(b"|")
    digest.update(prompt.encode("utf-8"))
    return digest.hexdigest()


def call_model(api_url: str, prompt: str, symbol: str, max_tokens: int, session: requests.Session) -> dict:
    skip_ssl_verify = any(host in api_url for host in ("ngrok-free.app", "ngrok.app"))
    response = session.post(
        api_url,
        json={"prompt": prompt, "symbol": symbol, "max_tokens": max_tokens},
        timeout=REQUEST_TIMEOUT,
        headers={"Content-Type": "application/json", "ngrok-skip-browser-warning": "true"},
        verify=not skip_ssl_verify,
    )
    response.raise_for_status()
    payload = response.json()
    if not payload.get("success", True):
        raise RuntimeError(payload.get("detail") or payload.get("error") or "Model API returned failure")
    return payload


def should_skip_ssl_verify(api_url: str) -> bool:
    return any(host in api_url for host in ("ngrok-free.app", "ngrok.app"))


async def call_model_async(
    api_url: str,
    prompt: str,
    symbol: str,
    max_tokens: int,
    session: aiohttp.ClientSession,
    skip_ssl_verify: bool,
) -> dict:
    last_error: Optional[Exception] = None
    for attempt in range(1, MAX_API_RETRIES + 1):
        try:
            async with session.post(
                api_url,
                json={"prompt": prompt, "symbol": symbol, "max_tokens": max_tokens},
                ssl=False if skip_ssl_verify else None,
            ) as response:
                if response.status >= 400:
                    body = await response.text()
                    raise RuntimeError(f"HTTP {response.status}: {body[:300]}")

                payload = await response.json(content_type=None)
                if not payload.get("success", True):
                    raise RuntimeError(payload.get("detail") or payload.get("error") or "Model API returned failure")
                return payload
        except Exception as exc:
            last_error = exc
            if attempt >= MAX_API_RETRIES:
                break
            await asyncio.sleep(min(0.5 * (2 ** (attempt - 1)), 3.0))

    raise RuntimeError(str(last_error) if last_error else "Unknown async API error")


async def fetch_payloads_async(
    api_url: str,
    request_items: List[Tuple[str, str, str]],
    max_tokens: int,
    concurrency: int,
) -> Tuple[Dict[str, dict], Dict[str, str]]:
    """Fetch missing model payloads concurrently.

    request_items: list of (prompt_hash, prompt, symbol)
    """
    if not request_items:
        return {}, {}

    resolved_concurrency = max(1, int(concurrency))
    skip_ssl_verify = should_skip_ssl_verify(api_url)
    semaphore = asyncio.Semaphore(resolved_concurrency)
    headers = {"Content-Type": "application/json", "ngrok-skip-browser-warning": "true"}
    timeout = aiohttp.ClientTimeout(total=REQUEST_TIMEOUT)

    results: Dict[str, dict] = {}
    errors: Dict[str, str] = {}

    async with aiohttp.ClientSession(timeout=timeout, headers=headers) as session:
        async def worker(p_hash: str, prompt: str, symbol: str) -> None:
            async with semaphore:
                try:
                    payload = await call_model_async(
                        api_url=api_url,
                        prompt=prompt,
                        symbol=symbol,
                        max_tokens=max_tokens,
                        session=session,
                        skip_ssl_verify=skip_ssl_verify,
                    )
                    results[p_hash] = payload
                except Exception as exc:
                    errors[p_hash] = str(exc)

        await asyncio.gather(*(worker(p_hash, prompt, symbol) for p_hash, prompt, symbol in request_items))

    return results, errors


# -----------------------------------------------------------------------------
# Main backtest loop
# -----------------------------------------------------------------------------

def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Backtest Trading-R1 against historical market data.")
    parser.add_argument("--input", default=str(DEFAULT_INPUT_FILE), help="Path to market_data.csv")
    parser.add_argument(
        "--backtest-csv",
        default=str(DEFAULT_BACKTEST_DATA_FILE),
        help="Dedicated CSV to store fetched backtest data",
    )
    parser.add_argument("--api-url", default="", help="Trading-R1 FastAPI /api/analyze endpoint")
    parser.add_argument("--symbols", default=",".join(DEFAULT_SYMBOLS), help="Comma-separated ticker list")
    parser.add_argument("--start", default=DEFAULT_START_DATE, help="Evaluation start date (YYYY-MM-DD)")
    parser.add_argument("--end", default=DEFAULT_END_DATE, help="Evaluation end date (YYYY-MM-DD)")
    parser.add_argument(
        "--refresh-data",
        action="store_true",
        help="Fetch a dedicated Yahoo Finance CSV before running the backtest",
    )
    parser.add_argument("--max-days", type=int, default=0, help="Optional cap per symbol for quick tests")
    parser.add_argument("--window-size", type=int, default=WINDOW_SIZE, help="Observation window size")
    parser.add_argument(
        "--concurrency",
        type=int,
        default=DEFAULT_API_CONCURRENCY,
        help="Number of concurrent API requests for uncached prompts",
    )
    parser.add_argument("--max-tokens", type=int, default=2500, help="Max tokens sent to the API")
    parser.add_argument("--cache-file", default=str(DEFAULT_CACHE_FILE), help="JSON cache of model responses")
    parser.add_argument("--output", default=str(DEFAULT_OUTPUT_FILE), help="CSV file for daily trades")
    parser.add_argument("--summary-output", default=str(DEFAULT_SUMMARY_FILE), help="CSV file for ticker summary")
    parser.add_argument("--scale", type=float, default=1.0, help="Optional multiplier for position intensity")
    parser.add_argument(
        "--slippage-fee",
        type=float,
        default=DEFAULT_SLIPPAGE_AND_FEE,
        help="Transaction cost per 1.0 notional position change (e.g. 0.001 = 10 bps)",
    )
    return parser.parse_args()


def main() -> int:
    load_workspace_env()
    args = parse_args()

    input_file = Path(args.input).expanduser().resolve()
    if not input_file.exists():
        print(f"ERROR: input file not found: {input_file}", file=sys.stderr)
        return 1

    api_url = resolve_api_url(args.api_url)

    symbols = [s.strip().upper() for s in args.symbols.split(",") if s.strip()]
    if not symbols:
        symbols = DEFAULT_SYMBOLS

    start_date = pd.Timestamp(args.start)
    end_date = pd.Timestamp(args.end)
    if pd.isna(start_date) or pd.isna(end_date):
        print("ERROR: invalid start or end date", file=sys.stderr)
        return 1

    print("=" * 80)
    print("Trading-R1 Backtest")
    print("=" * 80)
    print(f"Input:      {input_file}")
    print(f"API URL:    {api_url}")
    print(f"Symbols:    {', '.join(symbols)}")
    print(f"Window:     {start_date.date()} -> {end_date.date()}")
    print(f"WindowSize: {args.window_size} trading days")
    print(f"Concurrency:{max(1, int(args.concurrency))}")
    print(f"Max Tokens: {args.max_tokens}")
    print("=" * 80)

    dataset_source = input_file
    if args.refresh_data:
        dataset_source = Path(args.backtest_csv).expanduser().resolve()
        build_backtest_dataset(symbols, start_date, end_date, dataset_source, news_source_file=input_file)
    elif not dataset_source.exists():
        dataset_source = Path(args.backtest_csv).expanduser().resolve()
        if dataset_source.exists():
            print(f"Using existing dedicated backtest CSV: {dataset_source}")
        else:
            print("[WARN] Dedicated backtest CSV not found; fetching Yahoo Finance data now.")
            build_backtest_dataset(symbols, start_date, end_date, dataset_source, news_source_file=input_file)

    df = pd.read_csv(dataset_source, parse_dates=["data_date"])
    required_columns = {
        "symbol",
        "company_name",
        "sector",
        "industry",
        "data_date",
        "open_price",
        "high_price",
        "low_price",
        "close_price",
        "volume",
        "news_headlines",
    }
    missing_columns = sorted(required_columns - set(df.columns))
    if missing_columns:
        print(f"ERROR: CSV is missing columns: {', '.join(missing_columns)}", file=sys.stderr)
        return 1

    if df["news_headlines"].fillna("").astype(str).str.strip().eq("").all():
        print("News headlines are empty; enriching dataset from CSV source only.")
        fallback_news_frame = load_fallback_news_frame(input_file)

        enriched_rows = []
        for symbol in symbols:
            symbol_df = df[df["symbol"].str.upper() == symbol].sort_values("data_date").reset_index(drop=True)
            if symbol_df.empty:
                continue

            symbol_start = symbol_df["data_date"].min()
            symbol_end = symbol_df["data_date"].max() + pd.Timedelta(days=1)
            news_lookup = build_fallback_news_lookup(
                fallback_frame=fallback_news_frame,
                symbol=symbol,
                start_date=symbol_start,
                end_date=symbol_end,
            )
            if news_lookup:
                print(f"  {symbol}: CSV news days found = {len(news_lookup)}")

            placeholder_rows = 0
            for _, row in symbol_df.iterrows():
                row_dict = row.to_dict()
                row_key = pd.Timestamp(row_dict["data_date"]).normalize()
                headlines = news_lookup.get(row_key, [])
                if not headlines:
                    headlines = [FALLBACK_NEWS_HEADLINE]
                    placeholder_rows += 1
                row_dict["news_headlines"] = " | ".join(headlines)
                enriched_rows.append(row_dict)
            print(f"  {symbol}: placeholder headlines applied = {placeholder_rows}")

        if enriched_rows:
            df = pd.DataFrame(enriched_rows).sort_values(["symbol", "data_date"]).reset_index(drop=True)

        if df["news_headlines"].fillna("").astype(str).str.strip().eq("").all():
            print("[WARN] news_headlines remain empty after CSV fallback.")

    cache_file = Path(args.cache_file).expanduser().resolve()
    cache = load_cache(cache_file)
    trade_rows: List[TradeRow] = []
    summary_rows: List[MetricSummary] = []

    for symbol in symbols:
        symbol_df_all = df[df["symbol"].str.upper() == symbol].sort_values("data_date").reset_index(drop=True)
        symbol_df = symbol_df_all.copy()
        if symbol_df.empty:
            print(f"[WARN] No rows found for {symbol}, skipping.")
            continue

        # Keep all rows up to the evaluation end so we can build the historical window.
        symbol_df = symbol_df[symbol_df["data_date"] <= end_date].reset_index(drop=True)
        eval_mask = (symbol_df["data_date"] >= start_date) & (symbol_df.index >= args.window_size - 1)
        eval_indices = symbol_df.index[eval_mask].tolist()

        if args.max_days and args.max_days > 0:
            eval_indices = eval_indices[: args.max_days]

        if not eval_indices:
            print(f"[WARN] No evaluable rows for {symbol} in the requested window.")
            continue

        print(f"\n--- {symbol}: {len(eval_indices)} evaluation days ---")
        strategy_returns: List[float] = []
        previous_intensity = 0.0

        symbol_eval_items = []
        missing_requests: List[Tuple[str, str, str]] = []

        for day_count, idx in enumerate(eval_indices, start=1):
            if idx >= len(symbol_df) - 1:
                # Need a next day for the forward return.
                continue

            current_row = symbol_df.iloc[idx]
            next_row = symbol_df.iloc[idx + 1]
            if next_row["data_date"] > end_date:
                continue

            window_start = max(0, idx - args.window_size + 1)
            window_df = symbol_df.iloc[window_start : idx + 1].copy()
            prices = forward_fill(window_df["close_price"].tolist())

            prompt = build_user_prompt(symbol_df, idx)
            p_hash = prompt_hash(prompt, symbol, str(current_row["data_date"])[:10], args.max_tokens)

            symbol_eval_items.append(
                {
                    "day_count": day_count,
                    "idx": idx,
                    "current_row": current_row,
                    "next_row": next_row,
                    "p_hash": p_hash,
                }
            )

            if p_hash not in cache:
                missing_requests.append((p_hash, prompt, symbol))

        if missing_requests:
            print(
                f"  Fetching {len(missing_requests)} uncached prompts asynchronously "
                f"(concurrency={max(1, int(args.concurrency))})..."
            )
            fetched_payloads, fetch_errors = asyncio.run(
                fetch_payloads_async(
                    api_url=api_url,
                    request_items=missing_requests,
                    max_tokens=args.max_tokens,
                    concurrency=args.concurrency,
                )
            )

            cache.update(fetched_payloads)
            if fetched_payloads:
                save_cache(cache_file, cache)

            if fetch_errors:
                print(f"  [WARN] {len(fetch_errors)} prompts failed for {symbol}; these days will be skipped.")

        for item in symbol_eval_items:
            day_count = item["day_count"]
            idx = item["idx"]
            current_row = item["current_row"]
            next_row = item["next_row"]
            p_hash = item["p_hash"]

            payload = cache.get(p_hash)
            if payload is None:
                print(f"[ERROR] {symbol} {current_row['data_date'].date()}: missing payload after async fetch")
                continue

            decision, confidence, raw_response = extract_response_fields(payload)
            mapped_intensity = float(POSITION_MAP.get(decision, 0) * args.scale)
            intensity = resolve_target_intensity(decision, mapped_intensity, previous_intensity)
            position_change = abs(intensity - previous_intensity)
            close_price = safe_float(current_row["close_price"], 0.0) or 0.0
            next_close_price = safe_float(next_row["close_price"], 0.0) or 0.0
            if close_price <= 0 or next_close_price <= 0:
                continue

            forward_return = float((next_close_price - close_price) / close_price)
            gross_strategy_return = float(intensity * forward_return)
            transaction_cost_return = float(position_change * max(args.slippage_fee, 0.0))
            strategy_return = float(gross_strategy_return - transaction_cost_return)
            strategy_returns.append(strategy_return)

            trade_rows.append(
                TradeRow(
                    symbol=symbol,
                    data_date=str(current_row["data_date"]).split(" ")[0],
                    next_date=str(next_row["data_date"]).split(" ")[0],
                    close_price=close_price,
                    next_close_price=next_close_price,
                    forward_return=forward_return,
                    decision=decision,
                    intensity=intensity,
                    target_intensity=mapped_intensity,
                    previous_intensity=previous_intensity,
                    position_change=position_change,
                    confidence=int(confidence),
                    gross_strategy_return=gross_strategy_return,
                    transaction_cost_return=transaction_cost_return,
                    strategy_return=strategy_return,
                    prompt_hash=p_hash,
                    raw_response=raw_response,
                )
            )
            previous_intensity = intensity

            if day_count % 10 == 0 or day_count == len(eval_indices):
                print(
                    f"  {symbol} {day_count:>3}/{len(eval_indices)} | {current_row['data_date'].date()} | "
                    f"decision={decision:<11} | pos={intensity:+.2f} | d_pos={position_change:.2f} | "
                    f"fwd={forward_return:+.4%} | net={strategy_return:+.4%}"
                )

        cumulative_return, max_drawdown, equity_curve = equity_and_drawdown(strategy_returns)
        sr = sharpe_ratio(strategy_returns)

        # Compute hit rate only from the symbol-specific trade rows.
        symbol_trade_rows = [row for row in trade_rows if row.symbol == symbol]
        hr = hit_rate(symbol_trade_rows)
        
        avg_conf = float(np.mean([row.confidence for row in symbol_trade_rows])) if symbol_trade_rows else 0.0

        summary_rows.append(
            MetricSummary(
                symbol=symbol,
                trades=len(symbol_trade_rows),
                hit_rate=hr,
                cumulative_return=cumulative_return,
                sharpe_ratio=sr,
                max_drawdown=max_drawdown,
                avg_confidence=avg_conf,
            )
        )

        print(
            f"[DONE] {symbol} | trades={len(symbol_trade_rows)} | CR={cumulative_return:+.2%} | "
            f"SR={sr:.3f} | HR={hr:.2f}% | MDD={max_drawdown:+.2%}"
        )

    save_cache(cache_file, cache)

    if not trade_rows:
        print("ERROR: no trades were generated.", file=sys.stderr)
        return 1

    trades_df = pd.DataFrame([row.__dict__ for row in trade_rows])
    trades_output = Path(args.output).expanduser().resolve()
    trades_df.to_csv(trades_output, index=False)

    summary_df = pd.DataFrame(
        [
            {
                "symbol": row.symbol,
                "trades": row.trades,
                "hit_rate_pct": row.hit_rate,
                "cumulative_return_pct": row.cumulative_return * 100,
                "sharpe_ratio": row.sharpe_ratio,
                "max_drawdown_pct": row.max_drawdown * 100,
                "avg_confidence": row.avg_confidence,
            }
            for row in summary_rows
        ]
    )

    if not summary_df.empty:
        portfolio_daily_returns = (
            trades_df.groupby("data_date", as_index=False)["strategy_return"].sum().sort_values("data_date")
        )
        portfolio_returns = portfolio_daily_returns["strategy_return"].astype(float).tolist()
        portfolio_cr, portfolio_mdd, _ = equity_and_drawdown(portfolio_returns)
        portfolio_sr = sharpe_ratio(portfolio_returns)
        portfolio_hr = hit_rate([row for row in trade_rows if row.intensity != 0])
        aggregate_row = {
            "symbol": "ALL",
            "trades": int(summary_df["trades"].sum()),
            "hit_rate_pct": float(portfolio_hr),
            "cumulative_return_pct": float(portfolio_cr * 100),
            "sharpe_ratio": float(portfolio_sr),
            "max_drawdown_pct": float(portfolio_mdd * 100),
            "avg_confidence": float(np.mean(summary_df["avg_confidence"])),
        }
        summary_df = pd.concat([summary_df, pd.DataFrame([aggregate_row])], ignore_index=True)

    summary_output = Path(args.summary_output).expanduser().resolve()
    summary_df.to_csv(summary_output, index=False)

    print("\n" + "=" * 80)
    print("Backtest Summary")
    print("=" * 80)
    print(summary_df.to_string(index=False, float_format=lambda x: f"{x:.4f}"))
    print("=" * 80)
    print(f"Trades saved to:   {trades_output}")
    print(f"Summary saved to:   {summary_output}")
    print(f"Cache saved to:     {cache_file}")
    print("=" * 80)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
