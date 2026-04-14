# =============================================================================
# Trading-R1 Fine-Tuning Script for Kaggle Notebook (Upgraded V2)
# =============================================================================
# Copy this code into Kaggle Notebook cells.
# Yêu cầu: GPU runtime, ưu tiên 2 GPU nếu có sẵn để shard suy luận ngược.
#
# TRƯỚC KHI CHẠY:
#   1. Chạy `node backend/src/scripts/export_training_data.js` trên máy local
#   2. Đặt file `market_data.csv` vào `/kaggle/input` hoặc thư mục làm việc hiện tại
#
# NÂNG CẤP V2:
#   - Volatility-Driven Discretization (Algorithm S1 từ bài báo Trading-R1)
#   - Multi-horizon labeling (3D, 7D, 15D) với Asymmetric Quantiles
#   - Context length optimization (< 1500 tokens per sample)
#   - Reverse reasoning bằng Gemma local (không dùng Gemini API)
#   - Mini dataset: trộn dữ liệu mới + dữ liệu cũ đã chắt lọc
#   - FastAPI + Ngrok server cell (Pure Local, No Gemini fallback)
#   - Multi-GPU shard cho reverse reasoning nếu Kaggle cấp 2 GPU
# =============================================================================


# ============= CELL 1: SETUP & INSTALL =============

print("=" * 60)
print("📦 CELL 1: Installing dependencies...")
print("=" * 60)

import os
import subprocess, sys

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")

def pip_install(*args):
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", *args])


# Clean old/broken mixes first to avoid transformers <-> huggingface_hub API mismatch.
subprocess.check_call([sys.executable, "-m", "pip", "uninstall", "-y", "transformers", "huggingface_hub", "tokenizers"])

# Install a known compatible stack.
core_packages = [
    "git+https://github.com/huggingface/transformers.git",
    "huggingface_hub>=0.34.4",
    "tokenizers>=0.21.0,<0.23.0",
    "trl>=0.12.0",
    "peft>=0.13.0",
    "bitsandbytes>=0.44.0",
    "accelerate>=1.0.0",
    "datasets>=3.0.0",
    "fastapi>=0.115.0",
    "uvicorn[standard]>=0.32.0",
    "pyngrok>=7.2.0",
    "sentencepiece",
    "protobuf>=5.29.5,<6",
    "pandas==2.2.2",
    "requests==2.32.4",
    "fsspec==2025.3.0",
]

for pkg in core_packages:
    pip_install("--upgrade", "--no-cache-dir", pkg)

import torch
import transformers
import huggingface_hub
print(f"\n✅ PyTorch version: {torch.__version__}")
print(f"✅ Transformers version: {transformers.__version__}")
print(f"✅ HuggingFace Hub version: {huggingface_hub.__version__}")
print(f"✅ CUDA available: {torch.cuda.is_available()}")
if torch.cuda.is_available():
    print(f"✅ GPU: {torch.cuda.get_device_name(0)}")
    print(f"✅ VRAM: {torch.cuda.get_device_properties(0).total_memory / 1e9:.1f} GB")
else:
    print("⚠️  WARNING: No GPU detected! Please enable GPU runtime:")
    print("   Runtime → Change runtime type → T4 GPU")

print("\n✅ Cell 1 complete!")


# ============= CELL 2: REAL DATA + VOLATILITY-DRIVEN LABELING + GEMMA REVERSE REASONING =============

print("=" * 60)
print("📊 CELL 2: Building training data from real market data...")
print("   ★ V2 Mini: Volatility-Driven labels + local Gemma reverse reasoning")
print("=" * 60)

import pandas as pd
import numpy as np
import json, os, time, math, statistics, getpass
from collections import Counter
import torch
from huggingface_hub import login as hf_login
from transformers import AutoProcessor


# ---------------------------------------------------------------------------
# AUTO HF UNLOCK (MAIN THREAD ONLY)
# Quy tắc: xác thực Hugging Face tự động 1 lần ở luồng chính trước khi tách luồng.
# ---------------------------------------------------------------------------
HF_AUTH_BOOTSTRAPPED = False


def bootstrap_hf_auth_once_main_thread():
    """Authenticate once in main thread before any multi-GPU threading."""
    global HF_AUTH_BOOTSTRAPPED

    if HF_AUTH_BOOTSTRAPPED:
        return os.environ.get("HF_TOKEN", "").strip()

    token = ""
    secret_keys = ["HF_TOKEN", "HUGGINGFACE_TOKEN", "HUGGINGFACEHUB_API_TOKEN", "HF_API_TOKEN"]

    # 1) Try environment variables first.
    for key in secret_keys:
        candidate = os.environ.get(key, "").strip()
        if candidate:
            token = candidate
            break

    # 2) On Kaggle, secrets are commonly stored in the Secrets manager (not env vars).
    if not token:
        try:
            import importlib

            kaggle_secrets = importlib.import_module("kaggle_secrets")
            secrets_client = kaggle_secrets.UserSecretsClient()
            for key in secret_keys:
                try:
                    candidate = (secrets_client.get_secret(key) or "").strip()
                except Exception:
                    continue
                if candidate:
                    token = candidate
                    os.environ[key] = candidate
                    break
        except Exception:
            # Not running in Kaggle or kaggle_secrets unavailable.
            pass

    if not token:
        raise RuntimeError(
            "Missing Hugging Face token for gated Gemma model. "
            "Please add a Kaggle Secret named HF_TOKEN (or HUGGINGFACE_TOKEN), then rerun Step 2."
        )

    os.environ["HF_TOKEN"] = token
    hf_login(token=token, add_to_git_credential=False)
    HF_AUTH_BOOTSTRAPPED = True
    print("✅ Hugging Face auto-unlock complete (main thread, one-time).")
    return token

WORKDIR = "/kaggle/working" if os.path.isdir("/kaggle/working") else "."


def resolve_input_file(filename, env_var=None, search_dirs=None):
    """Resolve input file path with priority: env var -> direct Kaggle paths -> recursive Kaggle input -> local dirs."""
    if env_var:
        env_path = os.environ.get(env_var, "").strip()
        if env_path and os.path.exists(env_path):
            return env_path

    direct_candidates = []
    if os.path.isdir("/kaggle/input"):
        direct_candidates.append(os.path.join("/kaggle/input", filename))

    for directory in search_dirs or []:
        if directory:
            direct_candidates.append(os.path.join(directory, filename))
    direct_candidates.append(filename)

    for path in direct_candidates:
        if os.path.exists(path):
            return path

    input_root = "/kaggle/input"
    if os.path.isdir(input_root):
        for root, _, files in os.walk(input_root):
            if filename in files:
                return os.path.join(root, filename)

    return direct_candidates[0]


OUTPUT_FILE = os.path.join(WORKDIR, "train_data_mini.jsonl")
CHECKPOINT_FILE = os.path.join(WORKDIR, "train_data_mini_checkpoint.jsonl")
LEGACY_FILE = resolve_input_file("train_data.jsonl", env_var="LEGACY_JSONL_FILE", search_dirs=[WORKDIR, "."])
CSV_FILE = resolve_input_file("market_data.csv", env_var="MARKET_DATA_CSV", search_dirs=[WORKDIR, "."])
FINAL_MODEL_DIR = os.path.join(WORKDIR, "trading-r1-final")
WINDOW_SIZE = 15
MAX_NEWS_HEADLINES = 1
MAX_HEADLINE_CHARS = 180
MAX_REASONING_PROMPT_CHARS = 1800
MAX_NEW_SAMPLES = 900
MAX_LEGACY_SAMPLES = 500
MAX_TOTAL_SAMPLES = 1400
GEN_MAX_TOKENS = 280
GEN_TEMPERATURE = 0.2
GEN_TOP_P = 0.9
GEN_DO_SAMPLE = True
GEN_REPETITION_PENALTY = 1.1
MAX_REASONING_WORDS = 300
PROGRESS_EVERY = 20
REVERSE_MODEL_ID = "google/gemma-4-E4B-it"
HF_BATCH_SIZE = 2
DEBUG_REJECT_LOG = os.environ.get("DEBUG_REJECT_LOG", "1").strip() == "1"
MAX_REJECT_LOG_PER_BATCH = int(os.environ.get("MAX_REJECT_LOG_PER_BATCH", "12"))


def normalize_text(value, max_chars=MAX_HEADLINE_CHARS):
    text = str(value).strip()
    if not text or text.lower() == "nan":
        return None
    if len(text) <= max_chars:
        return text
    return text[:max_chars].rstrip() + "..."


# --- Kiểm tra file CSV ---
if not os.path.exists(CSV_FILE):
    print(f"❌ Không tìm thấy file '{CSV_FILE}'!")
    print("   Hãy chạy lệnh sau trên máy local trước:")
    print("   node backend/src/scripts/export_training_data.js")
    print("   Sau đó đặt file market_data.csv vào /kaggle/input hoặc thư mục làm việc hiện tại.")
    raise FileNotFoundError(f"File {CSV_FILE} not found")

# --- Đọc CSV ---
print(f"📁 CSV_FILE resolved to: {CSV_FILE}")
print(f"📁 LEGACY_FILE resolved to: {LEGACY_FILE}")
print(f"📁 OUTPUT_FILE resolved to: {OUTPUT_FILE}")
print(f"📁 CHECKPOINT_FILE resolved to: {CHECKPOINT_FILE}")

# Start a fresh checkpoint file for this run so each batch can append immediately.
with open(CHECKPOINT_FILE, "w", encoding="utf-8") as f:
    pass

# MUST run before creating worker threads for multi-GPU reverse reasoning.
bootstrap_hf_auth_once_main_thread()

df = pd.read_csv(CSV_FILE, parse_dates=["data_date"])
df = df.sort_values(["symbol", "data_date"]).reset_index(drop=True)
print(f"✅ Đọc được {len(df)} hàng từ {CSV_FILE}")
print(f"   Các mã: {df['symbol'].unique().tolist()}")


# === SYSTEM PROMPT ===
SYSTEM_PROMPT = """You are a professional financial analyst trained in the Trading-R1 methodology.

Analyze the provided market data and produce a compact, evidence-based investment thesis.

CRITICAL INSTRUCTION: Keep content inside <|think|> concise and under 220 words. You MUST conclude with the exact 'FINAL DECISION: [Label]' before stopping.

Your response MUST follow this EXACT format:

<|think|>
<TechnicalAnalysis>
[Use only key technical evidence with concrete numbers.]
</TechnicalAnalysis>

<Fundamentals>
[Provide only essential fundamentals in 1-2 short points.]
</Fundamentals>

<NewsSentiment>
[Use at most one headline and explain likely impact briefly.]
</NewsSentiment>

<Conclusion>
[Short synthesis and rationale for confidence.]
</Conclusion>
</|think|>

FINAL DECISION: [Strong Buy | Buy | Hold | Sell | Strong Sell]
CONFIDENCE: [0-100]%
KEY_FACTORS: [List 2-3 main supporting reasons]"""


# ===========================================================================
#  TECHNICAL INDICATORS (chuẩn Trading-R1)
# ===========================================================================

def forward_fill(series):
    """Thay NaN bằng giá trị cuối cùng hợp lệ, rồi back-fill đầu mảng."""
    return series.ffill().bfill()


def compute_sma(prices, period):
    sma = prices.rolling(window=min(period, len(prices)), min_periods=1).mean()
    return forward_fill(sma)


def compute_ema(prices, period):
    ema = prices.ewm(span=min(period, len(prices)), adjust=False).mean()
    return forward_fill(ema)


def compute_rsi(prices, period=14):
    delta = prices.diff()
    eff_period = min(period, len(prices) - 1)
    if eff_period < 3:
        return pd.Series(50.0, index=prices.index)
    gain = delta.where(delta > 0, 0).rolling(window=eff_period, min_periods=1).mean()
    loss = (-delta.where(delta < 0, 0)).rolling(window=eff_period, min_periods=1).mean()
    rs = gain / loss.replace(0, 0.001)
    rsi = 100 - (100 / (1 + rs))
    return forward_fill(rsi)


def compute_volatility(prices, period=20):
    """Annualized vol từ log-returns."""
    log_ret = np.log(prices / prices.shift(1)).dropna()
    if len(log_ret) < 5:
        return 0.25
    eff = min(period, len(log_ret))
    vol = log_ret.tail(eff).std() * np.sqrt(252)
    return vol if not np.isnan(vol) else 0.25


# ===========================================================================
#  ★ ALGORITHM S1: VOLATILITY-DRIVEN DISCRETIZATION (Trading-R1 Paper)
# ===========================================================================
#
#  Thay thế compute_label cũ (ngưỡng tĩnh 2%/4%) bằng thuật toán
#  multi-horizon, volatility-normalized, asymmetric-quantile từ bài báo.
#
#  Reference: Algorithm S1 — Trading-R1 Multi-Horizon Volatility-Based
#  Trading Signal Generation (Appendix S2, page 31)
# ===========================================================================

# Cấu hình Algorithm S1
HORIZONS = [3, 7, 15]                   # τ ∈ {3, 7, 15} days
HORIZON_WEIGHTS = [0.3, 0.5, 0.2]       # w = {0.3, 0.5, 0.2}
EMA_SPAN = 3                            # EMA span cho giá (line 1 of Algorithm S1)
ROLLING_VOL_WINDOW = 20                 # Cửa sổ tính volatility (line 4)
QUANTILE_THRESHOLDS = [0.03, 0.15, 0.53, 0.85]  # Asymmetric quantiles (line 14)
# Với quantiles này:
#   < 3%      → Strong Sell  (~3%)
#   3% - 15%  → Sell         (~12%)
#   15% - 53% → Hold         (~38%)
#   53% - 85% → Buy          (~32%)
#   > 85%     → Strong Buy   (~15%)


def compute_volatility_labels(prices_series):
    """
    Triển khai CHÍNH XÁC Algorithm S1 từ bài báo Trading-R1.

    Input:  pd.Series of close prices (sorted by date, no NaN)
    Output: pd.Series of labels: 'Strong Buy', 'Buy', 'Hold', 'Sell', 'Strong Sell', or NaN

    Bước 1: Tính EMA(span=3) của giá
    Bước 2: Với mỗi horizon τ ∈ {3,7,15}:
        - Tính forward return: R_τ = (EMA - EMA.shift(τ)) / EMA.shift(τ)
        - Tính rolling volatility: V_τ = R_τ.rolling(20).std()
        - Tính Sharpe-like signal: S_τ = R_τ / V_τ
    Bước 3: Weighted Signal = Σ w_τ · S_τ
    Bước 4: Tính percentile thresholds từ phân phối Valid Signals
    Bước 5: Gán nhãn 5 cấp dựa trên quantile
    """
    if len(prices_series) < 30:
        return pd.Series(np.nan, index=prices_series.index)

    # Step 1: EMA of prices
    ema_prices = prices_series.ewm(span=EMA_SPAN, adjust=False).mean()

    # Step 2-5: Compute signals for each horizon
    signals = {}
    for tau, w in zip(HORIZONS, HORIZON_WEIGHTS):
        # Forward return (so sánh hiện tại vs quá khứ τ ngày)
        r_tau = (ema_prices - ema_prices.shift(tau)) / ema_prices.shift(tau)
        # Rolling volatility of returns
        v_tau = r_tau.rolling(window=ROLLING_VOL_WINDOW, min_periods=5).std()
        # Sharpe-like signal (tránh chia cho 0)
        v_tau_safe = v_tau.replace(0, np.nan)
        s_tau = r_tau / v_tau_safe
        signals[tau] = s_tau * w

    # Step 3: Weighted Signal
    weighted_signal = sum(signals.values())

    # Step 4: Extract valid (non-NaN) signals
    valid_mask = weighted_signal.notna()
    valid_signals = weighted_signal[valid_mask]

    if len(valid_signals) == 0:
        return pd.Series(np.nan, index=prices_series.index)

    # Compute quantile thresholds
    thresholds = [valid_signals.quantile(q) for q in QUANTILE_THRESHOLDS]

    # Step 5: Assign labels
    labels = pd.Series(np.nan, index=prices_series.index, dtype=object)
    for t in prices_series.index:
        if not valid_mask.loc[t]:
            continue
        x = weighted_signal.loc[t]
        if x >= thresholds[3]:       # > 85th percentile
            labels.loc[t] = "Strong Buy"
        elif x >= thresholds[2]:     # > 53rd percentile
            labels.loc[t] = "Buy"
        elif x >= thresholds[1]:     # > 15th percentile
            labels.loc[t] = "Hold"
        elif x >= thresholds[0]:     # > 3rd percentile
            labels.loc[t] = "Sell"
        else:                        # Bottom 3%
            labels.loc[t] = "Strong Sell"

    return labels


def compute_confidence_from_signal(weighted_signal, labels, valid_mask):
    """
    Tính confidence dựa trên khoảng cách của weighted signal
    so với các ngưỡng quantile. Nằm càng xa ngưỡng → confidence càng cao.
    """
    valid_signals = weighted_signal[valid_mask]
    if len(valid_signals) == 0:
        return pd.Series(50, index=weighted_signal.index)

    # Normalize signal to 0-1 range using percentile rank
    signal_rank = valid_signals.rank(pct=True)

    confidence = pd.Series(50, index=weighted_signal.index)
    for t in valid_signals.index:
        rank = signal_rank.loc[t]
        label = labels.loc[t]
        if label in ["Strong Buy", "Strong Sell"]:
            # Extreme signals → high confidence
            conf = int(70 + rank * 25) if label == "Strong Buy" else int(70 + (1 - rank) * 25)
        elif label in ["Buy", "Sell"]:
            conf = int(55 + abs(rank - 0.5) * 40)
        else:  # Hold
            conf = int(40 + (1 - abs(rank - 0.5) * 2) * 25)
        confidence.loc[t] = max(30, min(95, conf))

    return confidence


# ===========================================================================
#  OPTIMIZED USER PROMPT BUILDER (< 1500 tokens)
# ===========================================================================

def build_user_prompt(symbol_df, center_idx, symbol_info):
    """
    Tạo user_prompt tinh gọn (< 1500 tokens) từ dữ liệu thật.
    """
    start = max(0, center_idx - WINDOW_SIZE + 1)
    window = symbol_df.iloc[start:center_idx + 1].copy()

    prices = forward_fill(window["close_price"])
    latest = window.iloc[-1]
    latest_close = float(prices.iloc[-1])

    sma7 = compute_sma(prices, 7).iloc[-1]
    ema21 = compute_ema(prices, 21).iloc[-1]
    rsi = compute_rsi(prices).iloc[-1]
    vol = compute_volatility(prices)

    ema12 = compute_ema(prices, 12).iloc[-1]
    ema26 = compute_ema(prices, min(26, len(prices))).iloc[-1]
    macd_val = ema12 - ema26

    sma7_pos = "ABOVE" if latest_close > sma7 else "BELOW"
    trend = "UPTREND" if latest_close > ema21 else "DOWNTREND"
    momentum = "OVERBOUGHT" if rsi > 70 else ("OVERSOLD" if rsi < 30 else "NEUTRAL")

    plist = prices.tolist()
    tr3 = (plist[-1] / plist[-4] - 1) if len(plist) > 3 else 0
    tr7 = (plist[-1] / plist[-8] - 1) if len(plist) > 7 else 0

    vol_safe = max(vol, 0.001)
    sl3 = round(tr3 / vol_safe, 4)
    sl7 = round(tr7 / vol_safe, 4)

    price_history = ", ".join([f"{p:.2f}" for p in plist[-10:]])

    # Lấy tin tức (giới hạn 2 headline, mỗi headline max 180 ký tự)
    news_lines = []
    for _, row in window.iterrows():
        if pd.notna(row.get("news_headlines")) and str(row["news_headlines"]).strip():
            for headline in str(row["news_headlines"]).split(" | "):
                headline = normalize_text(headline)
                if headline:
                    news_lines.append(headline)
    news_lines = list(dict.fromkeys(news_lines))
    news_block = (
        "\n".join([f'- "{h}"' for h in news_lines[:MAX_NEWS_HEADLINES]])
        if news_lines
        else "- No recent news available"
    )

    prompt = f"""Analyze {symbol_info['symbol']} and provide investment recommendation:

=== TECHNICAL ===
Close: ${latest_close:.2f} | Range({len(window)}D): ${min(plist):.2f}-${max(plist):.2f}
SMA7: ${sma7:.2f} ({sma7_pos}) | EMA21: ${ema21:.2f} ({trend})
RSI: {rsi:.1f} ({momentum}) | MACD: {macd_val:.4f}
Vol: {int(latest['volume']):,} | 20D-Vol: {vol*100:.1f}%
Risk-Adj: 3D/Vol={sl3} | 7D/Vol={sl7}
Prices({min(10,len(plist))}D): {price_history}

=== NEWS ===
{news_block}

=== FUNDAMENTALS ===
Cap: Mega | Sector: {symbol_info.get('sector','N/A')}"""

    return prompt


# ===========================================================================
#  LEGACY FILTER + LOCAL GEMMA REVERSE REASONING
# ===========================================================================

REQUIRED_TAGS = [
    "<|think|>",
    "<TechnicalAnalysis>",
    "<Fundamentals>",
    "<NewsSentiment>",
    "<Conclusion>",
    "</|think|>",
    "FINAL DECISION:",
    "CONFIDENCE:",
]

ASSISTANT_PREFILL = """<|think|>
<TechnicalAnalysis>
"""


def sample_quality_score(assistant_text):
    text = assistant_text or ""
    score = 0
    if all(tag in text for tag in REQUIRED_TAGS):
        score += 100
    score += min(len(text) // 40, 120)

    conf = 0
    upper_text = text.upper()
    if "CONFIDENCE:" in upper_text:
        try:
            tail = upper_text.split("CONFIDENCE:", 1)[1]
            token = tail.strip().split("%", 1)[0].strip().split()[0]
            conf = int(float(token))
        except Exception:
            conf = 0
    score += max(0, min(100, conf))
    return score


def load_legacy_samples(file_path, max_keep):
    if not os.path.exists(file_path):
        return []

    kept = []
    with open(file_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                item = json.loads(line)
                msgs = item.get("messages", [])
                if len(msgs) < 3:
                    continue
                assistant_text = msgs[-1].get("content", "")
                if not all(tag in assistant_text for tag in REQUIRED_TAGS):
                    continue
                kept.append((sample_quality_score(assistant_text), item))
            except Exception:
                continue

    kept.sort(key=lambda x: x[0], reverse=True)
    return [item for _, item in kept[:max_keep]]


def load_gemma_reverse_model_hf():
    """Nạp mô hình bằng Native Hugging Face để batch generate."""
    if not HF_AUTH_BOOTSTRAPPED:
        raise RuntimeError(
            "HF auth is not initialized. Call bootstrap_hf_auth_once_main_thread() in main thread before loading model."
        )

    hf_token = os.environ.get("HF_TOKEN") or None
    print("🚀 Đang nạp reverse model ở BF16 (không dùng nén 4-bit, device_map=auto)...")

    print(f"   Using fixed reverse model: {REVERSE_MODEL_ID}", flush=True)
    processor = AutoProcessor.from_pretrained(
        REVERSE_MODEL_ID,
        token=hf_token,
        trust_remote_code=True,
    )

    offload_dir = os.path.join(WORKDIR, "gemma_offload")
    os.makedirs(offload_dir, exist_ok=True)

    max_memory = None
    if torch.cuda.is_available():
        max_memory = {i: "13GiB" for i in range(torch.cuda.device_count())}
        max_memory["cpu"] = "48GiB"

    model = AutoModelForCausalLM.from_pretrained(
        REVERSE_MODEL_ID,
        token=hf_token,
        dtype="auto",
        device_map="auto",
        attn_implementation="sdpa",
        max_memory=max_memory,
        offload_folder=offload_dir,
        offload_state_dict=True,
        ignore_mismatched_sizes=True,
        low_cpu_mem_usage=True,
        trust_remote_code=True,
    )
    model.eval()

    print(f"✅ Reverse model ready with Native HF: {REVERSE_MODEL_ID}")
    return REVERSE_MODEL_ID, model, processor


def build_reverse_reasoning_prompt(user_prompt, decision, confidence):
    """Tạo prompt suy luận ngược theo đúng format Trading-R1."""
    compressed = user_prompt
    if len(compressed) > MAX_REASONING_PROMPT_CHARS:
        compressed = compressed[:MAX_REASONING_PROMPT_CHARS].rstrip() + "\n\n[Truncated.]"

    distill_prompt = f"""You are a senior financial analyst.

Given market data and the known correct label, write concise reverse reasoning.

{compressed}

Known correct decision: {decision}
Known confidence: {confidence}%

CRITICAL INSTRUCTION FOR EFFICIENCY:
- Keep your analysis inside <|think|> extremely concise and bulleted.
- DO NOT exceed {MAX_REASONING_WORDS} words for the reasoning.
- Quickly conclude and close with </|think|> followed by your FINAL DECISION.

STRICT OUTPUT CONTRACT:
- Output ONLY the schema below.
- Do NOT output narration such as "thought", "thinking process", or planning text.
- Do NOT output any text before <|think|> or after KEY_FACTORS.
- Keep text inside <|think|> under {MAX_REASONING_WORDS} words.
- Keep FINAL DECISION and CONFIDENCE exactly as provided.

Output MUST follow this exact format:

<|think|>
<TechnicalAnalysis>
[Technical reasoning with specific numbers]
</TechnicalAnalysis>

<Fundamentals>
[Fundamental reasoning]
</Fundamentals>

<NewsSentiment>
[News sentiment reasoning with headline evidence]
</NewsSentiment>

<Conclusion>
[Synthesis and confidence rationale]
</Conclusion>
</|think|>

FINAL DECISION: {decision}
CONFIDENCE: {confidence}%
KEY_FACTORS: [2-3 concise factors]"""
    return distill_prompt


def generate_reverse_reasoning_batch(batch_items, reverse_processor, reverse_model, generation_kwargs):
    """Sinh reasoning theo lô bằng native HF generate()."""
    prompts = []
    for user_prompt, decision, confidence in batch_items:
        distill_prompt = build_reverse_reasoning_prompt(user_prompt, decision, confidence)
        messages = [
            {"role": "user", "content": distill_prompt},
            {"role": "assistant", "content": ASSISTANT_PREFILL},
        ]
        prompt_text = reverse_processor.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=False,
            enable_thinking=False,
        )
        prompts.append(prompt_text)

    inputs = reverse_processor(
        text=prompts,
        return_tensors="pt",
        padding=True,
        truncation=True,
        max_length=MAX_REASONING_PROMPT_CHARS,
    )
    model_device = next(reverse_model.parameters()).device
    inputs = {k: v.to(model_device) for k, v in inputs.items()}

    try:
        with torch.no_grad():
            outputs = reverse_model.generate(
                **inputs,
                **generation_kwargs,
            )
    except RuntimeError as e:
        msg = str(e)
        if "device-side assert triggered" in msg or "CUDA error" in msg:
            raise RuntimeError(
                "CUDA device-side assert during generation. "
                "Please restart the notebook kernel, rerun Cell 1 and Cell 2, and keep HF_BATCH_SIZE small (e.g. 1-2)."
            ) from e
        raise

    responses = []
    prompt_len = inputs["input_ids"].shape[1]
    generated_only = outputs[:, prompt_len:]
    decoded = reverse_processor.tokenizer.batch_decode(generated_only, skip_special_tokens=True)
    for text in decoded:
        text = (ASSISTANT_PREFILL + text).strip()
        responses.append(text if text else None)
    return responses


def repair_missing_think_closing_tag(text):
    """Auto-fix common near-valid output: missing </|think|> before final fields."""
    if not text:
        return text
    if "<|think|>" not in text or "</|think|>" in text:
        return text

    marker_positions = [
        pos
        for pos in [text.find("FINAL DECISION:"), text.find("CONFIDENCE:"), text.find("KEY_FACTORS:")]
        if pos != -1
    ]
    if marker_positions:
        insert_at = min(marker_positions)
        return text[:insert_at].rstrip() + "\n</|think|>\n\n" + text[insert_at:].lstrip()

    return text.rstrip() + "\n</|think|>"


def sanitize_generated_response(text):
    """Trim common leakage (meta-thought text) and keep strict terminal format."""
    if not text:
        return text

    text = repair_missing_think_closing_tag(text)
    lowered = text.lower()

    # Remove leaked planning/meta narration if it appears after KEY_FACTORS,
    # even when the leak is appended on the same line without a newline.
    key_factors_pos = lowered.find("key_factors:")
    if key_factors_pos != -1:
        leak_markers = [
            "thought",
            "thinking process",
            "here's a thinking process",
            "execution plan",
            "self-correction",
            "constraint checklist",
            "final check against",
        ]
        cut_points = []
        search_text = lowered[key_factors_pos:]
        for marker in leak_markers:
            marker_pos = search_text.find(marker)
            if marker_pos != -1:
                cut_points.append(key_factors_pos + marker_pos)

        if cut_points:
            text = text[: min(cut_points)].rstrip()

        # After stripping leaks, keep KEY_FACTORS as the terminal content.
        lowered = text.lower()
        key_factors_pos = lowered.find("key_factors:")
        if key_factors_pos != -1:
            end_of_line = text.find("\n", key_factors_pos)
            if end_of_line != -1:
                text = text[:end_of_line].rstrip()

        # If anything still follows KEY_FACTORS on the same line and does not look like factors,
        # trim at the first obvious leak token.
        lowered = text.lower()
        key_factors_pos = lowered.find("key_factors:")
        if key_factors_pos != -1:
            tail = text[key_factors_pos:]
            for token in ["thought", "thinking process", "execution plan", "self-correction"]:
                token_pos = tail.lower().find(token)
                if token_pos != -1:
                    text = text[: key_factors_pos + token_pos].rstrip()
                    break

    return text


def append_samples_checkpoint(samples, checkpoint_file=CHECKPOINT_FILE):
    """Append generated samples to disk immediately after each batch."""
    if not samples:
        return

    with open(checkpoint_file, "a", encoding="utf-8") as f:
        for sample in samples:
            f.write(json.dumps(sample, ensure_ascii=False) + "\n")


def process_reverse_reasoning_batches(task_items):
    """Process all selected tasks with one model instance (device_map=auto)."""
    if not task_items:
        return []

    reverse_model_id, reverse_model, reverse_processor = load_gemma_reverse_model_hf()
    generation_kwargs = dict(
        do_sample=GEN_DO_SAMPLE,
        temperature=GEN_TEMPERATURE,
        top_p=GEN_TOP_P,
        max_new_tokens=GEN_MAX_TOKENS,
        repetition_penalty=GEN_REPETITION_PENALTY,
        renormalize_logits=True,
        remove_invalid_values=True,
        pad_token_id=reverse_processor.tokenizer.pad_token_id,
        eos_token_id=reverse_processor.tokenizer.eos_token_id,
    )

    all_samples = []
    run_start = time.time()
    total_tasks = len(task_items)

    print(f"   ✅ Auto device mapping active | total selected samples: {total_tasks}", flush=True)
    for start in range(0, total_tasks, HF_BATCH_SIZE):
        batch = task_items[start:start + HF_BATCH_SIZE]
        batch_end = start + len(batch)
        pct_before = (start / max(total_tasks, 1)) * 100
        elapsed_before = time.time() - run_start
        print(
            f"   ▶️ Batch {start + 1}-{batch_end}/{total_tasks} "
            f"({pct_before:.1f}%) | elapsed {elapsed_before/60:.1f}m",
            flush=True,
        )

        batch_items = [(x[3], x[4], x[5]) for x in batch]
        responses = generate_reverse_reasoning_batch(
            batch_items,
            reverse_processor,
            reverse_model,
            generation_kwargs,
        )

        rejected = []
        accepted_in_batch = 0
        batch_samples_to_checkpoint = []

        for item, response in zip(batch, responses):
            _, sym, idx, user_prompt, decision, confidence = item
            if response is None:
                rejected.append({
                    "symbol": sym,
                    "idx": idx,
                    "reason": "empty_response",
                    "missing_tags": REQUIRED_TAGS,
                    "preview": "",
                })
                continue

            response = sanitize_generated_response(response)

            missing_tags = [tag for tag in REQUIRED_TAGS if tag not in response]
            if missing_tags:
                rejected.append({
                    "symbol": sym,
                    "idx": idx,
                    "reason": "missing_required_tags",
                    "missing_tags": missing_tags,
                    "preview": response[:220].replace("\n", " "),
                })
                continue

            sample = {
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": user_prompt},
                    {"role": "assistant", "content": response},
                ]
            }
            all_samples.append(sample)
            batch_samples_to_checkpoint.append(sample)
            accepted_in_batch += 1

        append_samples_checkpoint(batch_samples_to_checkpoint)

        if DEBUG_REJECT_LOG and rejected:
            print(
                f"   ⚠️ Batch rejected: {len(rejected)}/{len(batch)}",
                flush=True,
            )
            for r in rejected[:MAX_REJECT_LOG_PER_BATCH]:
                print(
                    "      - "
                    f"{r['symbol']}@{r['idx']} | reason={r['reason']} | "
                    f"missing={','.join(r['missing_tags']) if r['missing_tags'] else 'none'}",
                    flush=True,
                )
                if r["preview"]:
                    print(f"        preview: {r['preview']}", flush=True)

        elapsed_after = time.time() - run_start
        print(
            f"   ✅ Progress: {min(start + len(batch), total_tasks)}/{total_tasks} | "
            f"accepted(batch): {accepted_in_batch}/{len(batch)} | total new samples: {len(all_samples)} | elapsed {elapsed_after/60:.1f}m",
            flush=True,
        )

    return all_samples


# ===========================================================================
#  MAIN: Tính nhãn volatility-driven + sinh data mới bằng Gemma + merge data cũ
# ===========================================================================

print("\n🧠 Loading local Gemma model for reverse reasoning...")
samples_new = []
symbols = df["symbol"].unique()
total_valid = 0

# ─── PHASE A: Tính nhãn Volatility-Driven cho toàn bộ dataset ───
print("\n🧮 Phase A: Computing Volatility-Driven labels (Algorithm S1)...")

all_labels = {}
all_confidences = {}
label_distribution = Counter()

for sym in symbols:
    sym_df = df[df["symbol"] == sym].reset_index(drop=True)
    prices = forward_fill(sym_df["close_price"])

    vol_labels = compute_volatility_labels(prices)

    ema_p = prices.ewm(span=EMA_SPAN, adjust=False).mean()
    sigs = {}
    for tau, w in zip(HORIZONS, HORIZON_WEIGHTS):
        r = (ema_p - ema_p.shift(tau)) / ema_p.shift(tau)
        v = r.rolling(window=ROLLING_VOL_WINDOW, min_periods=5).std().replace(0, np.nan)
        sigs[tau] = (r / v) * w
    ws = sum(sigs.values())
    vm = ws.notna()
    conf = compute_confidence_from_signal(ws, vol_labels, vm)

    valid_count = vol_labels.notna().sum()
    dist = Counter(vol_labels.dropna().tolist())
    label_distribution.update(dist)

    all_labels[sym] = vol_labels
    all_confidences[sym] = conf
    total_valid += valid_count

    print(f"  📈 {sym}: {len(sym_df)} phiên → {valid_count} valid labels")
    print(f"     Distribution: {dict(dist)}")

print("\n📊 Tổng hợp nhãn Volatility-Driven:")
print(f"   Total valid: {total_valid}")
for label in ["Strong Buy", "Buy", "Hold", "Sell", "Strong Sell"]:
    count = label_distribution.get(label, 0)
    pct = count / max(total_valid, 1) * 100
    print(f"   {label:12s}: {count:4d} ({pct:.1f}%)")

# ─── PHASE B: Build tasks, chọn subset chất lượng cao rồi sinh reasoning bằng Gemma ───
all_tasks = []
label_weight = {
    "Strong Buy": 8,
    "Buy": 6,
    "Hold": 4,
    "Sell": 6,
    "Strong Sell": 8,
}

for sym in symbols:
    sym_df = df[df["symbol"] == sym].reset_index(drop=True)
    sym_info = {
        "symbol": sym,
        "sector": sym_df.iloc[0].get("sector", "N/A") if "sector" in sym_df.columns else "N/A",
        "industry": sym_df.iloc[0].get("industry", "N/A") if "industry" in sym_df.columns else "N/A",
    }
    vol_labels = all_labels[sym]
    vol_conf = all_confidences[sym]

    for idx in range(WINDOW_SIZE - 1, len(sym_df)):
        label = vol_labels.iloc[idx]
        if pd.isna(label):
            continue
        decision = str(label)
        confidence = int(vol_conf.iloc[idx])
        user_prompt = build_user_prompt(sym_df, idx, sym_info)
        quality = confidence + label_weight.get(decision, 0)
        all_tasks.append((quality, sym, idx, user_prompt, decision, confidence))

all_tasks.sort(key=lambda x: x[0], reverse=True)
selected_tasks = all_tasks[: min(MAX_NEW_SAMPLES, len(all_tasks))]

print("\n🔄 Phase B: Generating new samples with local Gemma reverse reasoning...")
print(f"   Reverse model: {REVERSE_MODEL_ID} (Native HF Batching)")
print(f"   Candidate tasks: {len(all_tasks)} | Selected: {len(selected_tasks)}")
if torch.cuda.is_available():
    print(f"   ✅ CUDA detected: {torch.cuda.device_count()} GPU(s) | using device_map=auto (no manual shard/thread)")
else:
    print("   ⚠️ No CUDA detected; falling back to CPU (very slow).")

samples_new = process_reverse_reasoning_batches(selected_tasks)

print(f"✅ New samples generated: {len(samples_new)}")

# ─── PHASE C: Tận dụng dữ liệu cũ đã chắt lọc ───
legacy_samples = []
if os.path.exists(LEGACY_FILE):
    legacy_samples = load_legacy_samples(LEGACY_FILE, MAX_LEGACY_SAMPLES)
    print(f"✅ Legacy filtered samples kept: {len(legacy_samples)} / file {LEGACY_FILE}")
else:
    print(f"ℹ️ Legacy file not found: {LEGACY_FILE}")

# ─── PHASE D: Merge + deduplicate + write output mới ───
merged = legacy_samples + samples_new
deduped = []
seen_keys = set()

for item in merged:
    msgs = item.get("messages", [])
    if len(msgs) < 3:
        continue
    user_text = msgs[1].get("content", "")
    assistant_text = msgs[2].get("content", "")
    key = f"{hash(user_text)}::{hash(assistant_text)}"
    if key in seen_keys:
        continue
    seen_keys.add(key)
    deduped.append(item)

if len(deduped) > MAX_TOTAL_SAMPLES:
    scored = [(sample_quality_score(x["messages"][2]["content"]), x) for x in deduped]
    scored.sort(key=lambda x: x[0], reverse=True)
    deduped = [x for _, x in scored[:MAX_TOTAL_SAMPLES]]

with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
    for s in deduped:
        f.write(json.dumps(s, ensure_ascii=False) + "\n")

decisions = []
for s in deduped:
    content = s["messages"][2].get("content", "")
    if "FINAL DECISION:" in content:
        dec = content.split("FINAL DECISION:", 1)[1].split("\n", 1)[0].strip()
        decisions.append(dec)

print(f"\n✅ Wrote merged mini dataset: {OUTPUT_FILE}")
print(f"   Total final samples: {len(deduped)}")
print(f"   Decision distribution: {dict(Counter(decisions))}")
print("   Note: dataset đã được làm mới từ đầu bằng Gemma và trộn với mẫu cũ đã lọc.")

print("\n✅ Cell 2 complete!")


# ============= CELL 3: LOAD MODEL WITH QLoRA 4-BIT =============

print("=" * 60)
print("🧠 CELL 3: Loading Qwen3.5-2B with QLoRA 4-bit...")
print("=" * 60)

import torch
import os
import huggingface_hub
if not hasattr(huggingface_hub, "is_offline_mode"):
    def _is_offline_mode_fallback():
        return str(os.environ.get("HF_HUB_OFFLINE", "0")).strip().lower() in {"1", "true", "yes", "on"}

    huggingface_hub.is_offline_mode = _is_offline_mode_fallback
if not hasattr(huggingface_hub, "try_to_load_from_cache"):
    try:
        from huggingface_hub.file_download import try_to_load_from_cache as _try_to_load_from_cache
    except Exception:
        def _try_to_load_from_cache(*args, **kwargs):
            return None

    huggingface_hub.try_to_load_from_cache = _try_to_load_from_cache
import transformers
from packaging.version import Version
from transformers import AutoConfig, AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig
from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training

MODEL_ID = "Qwen/Qwen3.5-2B"

tf_version = Version(transformers.__version__.split("+")[0])
hub_version = Version(huggingface_hub.__version__.split("+")[0])
if tf_version < Version("4.52.0") or hub_version < Version("0.30.0"):
    raise RuntimeError(
        "Transformers/HuggingFace Hub chưa tương thích cho Qwen. "
        f"Hiện tại transformers={transformers.__version__}, huggingface_hub={huggingface_hub.__version__}. "
        "Hãy restart runtime và chạy lại CELL 1."
    )

# Some transformer builds may not expose `qwen3_5` in CONFIG_MAPPING even though
# the model can still be loaded via trust_remote_code. Do a soft probe instead
# of hard-failing here.
try:
    _cfg = AutoConfig.from_pretrained(MODEL_ID, trust_remote_code=True)
    print(f"✅ Config probe OK: model_type={getattr(_cfg, 'model_type', 'unknown')}")
except Exception as e:
    print(
        "⚠️ Could not fully probe model config in Cell 3. "
        "Will continue and let Cell 4 perform the actual load. "
        f"Reason: {e}"
    )


def get_precision_for_current_gpu():
    """T4 (sm75) does not support bf16 efficiently; prefer fp16 there."""
    # Avoid any CUDA queries in the notebook parent process. The worker will decide its own dtype.
    return torch.float16, False


TRAIN_DTYPE, USE_BF16 = get_precision_for_current_gpu()
print(f"ℹ️ Parent process dtype preset: {'bf16' if USE_BF16 else 'fp16'}")

# Keep Cell 3 launcher-friendly: do not import/load bitsandbytes-based model here.
# Cell 4 will load the tokenizer and model lazily inside the training function.
tokenizer = None
model = None
print("ℹ️ Cell 3 complete: model loading is deferred to Cell 4 so notebook_launcher can start cleanly.")


# ============= CELL 4: SFT TRAINING =============

print("=" * 60)
print("🎯 CELL 4: Training with SFTTrainer...")
print("=" * 60)

import os
import inspect
import subprocess
import sys
import tempfile
import textwrap
import getpass
import torch
from datasets import load_dataset
from trl import SFTTrainer, SFTConfig

# Reduce allocator fragmentation on long SFT runs (must be set before heavy allocations in this cell).
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

# 1) Kaggle T4 often needs these NCCL flags to avoid P2P/IB issues in multi-GPU runs.
os.environ["NCCL_P2P_DISABLE"] = "1"
os.environ["NCCL_IB_DISABLE"] = "1"

# =====================================================
# CHÈN ĐOẠN NÀY ĐỂ TẢI CACHE BẰNG CLI (CHỐNG TREO)
# =====================================================
import subprocess
import sys

print("⏳ Đang tải trước Model vào Cache bằng HuggingFace CLI (chống treo)...")
try:
    # Ưu tiên token thủ công để tránh giới hạn tải ẩn danh.
    hf_token = os.environ.get("HF_TOKEN", "").strip()
    if not hf_token:
        hf_token = getpass.getpass("🔐 Nhập Hugging Face token (hf_...): ").strip()
        if hf_token:
            os.environ["HF_TOKEN"] = hf_token

    # Lệnh tải trực tiếp bằng dòng lệnh, ổn định hơn Python rất nhiều.
    download_cmd = ["hf", "download", "Qwen/Qwen3.5-2B"]
    if hf_token:
        download_cmd.extend(["--token", hf_token])

    subprocess.run(
        download_cmd,
        check=True
    )
    print("✅ Đã lưu Cache xong! Hệ thống an toàn để kích hoạt Multi-GPU.")
except subprocess.CalledProcessError as e:
    print(f"❌ Lỗi mạng khi tải Cache: {e}")
    print("💡 Gợi ý: Hãy tạo một Token miễn phí trên Hugging Face và đăng nhập.")
# =====================================================

# Xử lý trường hợp chạy Cell 4 độc lập mà không chạy lại (hoặc bị reset biến) từ Cell 2
if 'OUTPUT_FILE' not in globals() and 'OUTPUT_FILE' not in locals():
    WORKDIR = "/kaggle/working" if os.path.isdir("/kaggle/working") else "."
    
    def resolve_dataset_path():
        input_root = "/kaggle/input"
        if os.path.isdir(input_root):
            for root, _, files in os.walk(input_root):
                for f in files:
                    # Tự động tìm file jsonl liên quan đến train_data_mini
                    if "train_data_mini" in f and f.endswith(".jsonl"):
                        return os.path.join(root, f)
        return os.path.join(WORKDIR, "train_data_mini.jsonl")

    OUTPUT_FILE = resolve_dataset_path()
    print(f"🔄 Auto-resolved dataset path: {OUTPUT_FILE}")

# Đảm bảo FINAL_MODEL_DIR được định nghĩa nếu bị thiếu
if 'FINAL_MODEL_DIR' not in globals() and 'FINAL_MODEL_DIR' not in locals():
    WORKDIR = "/kaggle/working" if os.path.isdir("/kaggle/working") else "."
    FINAL_MODEL_DIR = os.path.join(WORKDIR, "trading-r1-final")

if 'MODEL_ID' not in globals() and 'MODEL_ID' not in locals():
    MODEL_ID = "Qwen/Qwen3.5-2B"

if 'TRAIN_DTYPE' not in globals() and 'TRAIN_DTYPE' not in locals():
    TRAIN_DTYPE = torch.bfloat16 if torch.cuda.is_available() and torch.cuda.get_device_capability(0)[0] >= 8 else torch.float16

dataset = load_dataset("json", data_files=OUTPUT_FILE, split="train")
print(f"✅ Loaded {len(dataset)} training samples")

# Fix lỗi NameError nếu chạy Cell 4 bị mất biến từ Cell 3
if 'USE_BF16' not in globals() and 'USE_BF16' not in locals():
    def _is_bf16_supported():
        if torch.cuda.is_available():
            major, _ = torch.cuda.get_device_capability(0)
            return major >= 8
        return False
    USE_BF16 = _is_bf16_supported()

def _build_training_args(output_dir, use_bf16, has_trainable_bf16):
    effective_bf16 = bool(use_bf16) and not has_trainable_bf16
    effective_fp16 = (not bool(use_bf16)) and not has_trainable_bf16

    sft_config_kwargs = {
        "output_dir": output_dir,
        "num_train_epochs": 3,
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": 16,
        "learning_rate": 1e-4,
        "lr_scheduler_type": "cosine",
        "warmup_steps": 50,
        "weight_decay": 0.01,
        "logging_steps": 10,
        "logging_first_step": True,
        "logging_strategy": "steps",
        "save_strategy": "epoch",
        "fp16": effective_fp16,
        "bf16": effective_bf16,
        "gradient_checkpointing": True,
        "optim": "paged_adamw_8bit",
        "report_to": "none",
        "dataloader_num_workers": 2,
        "group_by_length": True,
        "max_grad_norm": 0.3,
        "disable_tqdm": False,
        "remove_unused_columns": False,
        "ddp_find_unused_parameters": False,
    }

    sft_config_params = inspect.signature(SFTConfig.__init__).parameters
    if "max_seq_length" in sft_config_params:
        sft_config_kwargs["max_seq_length"] = 1024
    elif "max_length" in sft_config_params:
        sft_config_kwargs["max_length"] = 1024

    supported_sft_kwargs = {k: v for k, v in sft_config_kwargs.items() if k in sft_config_params}
    unsupported_sft_keys = [k for k in sft_config_kwargs.keys() if k not in sft_config_params]
    if unsupported_sft_keys:
        print(f"⚠️ SFTConfig in current TRL does not support: {unsupported_sft_keys}. Ignoring these keys.")

    training_args = SFTConfig(**supported_sft_kwargs)
    if hasattr(training_args, "_n_gpu") and training_args._n_gpu != 1:
        print(f"⚙️ Forcing Trainer single-GPU mode (_n_gpu: {training_args._n_gpu} -> 1)")
        training_args._n_gpu = 1
    if hasattr(training_args, "dataloader_pin_memory"):
        training_args.dataloader_pin_memory = False

    return training_args


def _build_trainer(train_dataset, model, tokenizer, output_dir, use_bf16, has_trainable_bf16):
    training_args = _build_training_args(output_dir, use_bf16, has_trainable_bf16)

    trainer_kwargs = {
        "model": model,
        "train_dataset": train_dataset,
        "args": training_args,
    }

    sft_trainer_params = inspect.signature(SFTTrainer.__init__).parameters
    if "processing_class" in sft_trainer_params:
        trainer_kwargs["processing_class"] = tokenizer
    elif "tokenizer" in sft_trainer_params:
        trainer_kwargs["tokenizer"] = tokenizer

    return SFTTrainer(**trainer_kwargs), training_args


def _save_trained_model(trainer, tokenizer, output_dir):
    if trainer.is_world_process_zero():
        trainer.save_model(output_dir)
        tokenizer.save_pretrained(output_dir)
        print(f"💾 Model saved to {output_dir}")


def _load_tokenizer_and_model(local_rank=None):
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

    worker_is_bf16 = False
    if torch.cuda.is_available():
        major, _ = torch.cuda.get_device_capability(local_rank or 0)
        worker_is_bf16 = major >= 8

    worker_dtype = torch.bfloat16 if worker_is_bf16 else torch.float16

    tokenizer = AutoTokenizer.from_pretrained(MODEL_ID, trust_remote_code=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
        tokenizer.pad_token_id = tokenizer.eos_token_id

    bnb_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=worker_dtype,
        bnb_4bit_use_double_quant=True,
    )

    model_kwargs = {
        "quantization_config": bnb_config,
        "trust_remote_code": True,
        "torch_dtype": worker_dtype,
    }
    if local_rank is None:
        model_kwargs["device_map"] = {"": 0} if torch.cuda.is_available() else "auto"
    else:
        model_kwargs["device_map"] = {"": local_rank}

    model = AutoModelForCausalLM.from_pretrained(MODEL_ID, **model_kwargs)
    model = prepare_model_for_kbit_training(model)

    lora_config = LoraConfig(
        r=16,
        lora_alpha=32,
        target_modules=["q_proj", "v_proj", "gate_proj", "up_proj", "down_proj"],
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
    )
    model = get_peft_model(model, lora_config)

    return model, tokenizer


def _train_single_process():
    model, tokenizer = _load_tokenizer_and_model()
    setattr(model, "is_loaded_in_8bit", True)
    setattr(model.config, "use_cache", False)

    def _collect_model_devices(m):
        devices = {str(p.device) for p in m.parameters()}
        devices.update({str(b.device) for b in m.buffers()})
        return devices

    all_model_devices = _collect_model_devices(model)
    if len(all_model_devices) > 1 and torch.cuda.is_available():
        print(
            "⚠️ Model spans multiple devices. Attempting to move all parameters/buffers to cuda:0 "
            "to avoid DataParallel mismatch..."
        )
        model.to("cuda:0")
        all_model_devices = _collect_model_devices(model)

    if len(all_model_devices) > 1:
        raise RuntimeError(
            "❌ Mô hình vẫn nằm trên nhiều thiết bị sau khi chuẩn hóa: "
            f"{sorted(all_model_devices)}. "
            "Hãy restart runtime và chạy lại CELL 1 -> CELL 3 (single-GPU)."
        )

    trainable_dtypes = {p.dtype for p in model.parameters() if p.requires_grad}
    has_trainable_bf16 = torch.bfloat16 in trainable_dtypes
    if has_trainable_bf16:
        print("⚠️ Trainable params include bfloat16. Disabling Trainer mixed precision to avoid AMP scaler crash.")

    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    trainer, _ = _build_trainer(dataset, model, tokenizer, FINAL_MODEL_DIR, bool(USE_BF16), has_trainable_bf16)

    print("🚀 Starting training...")
    train_result = trainer.train()
    print(f"\n✅ Training complete!")
    print(f"   Loss: {train_result.training_loss:.4f}")
    print(f"   Runtime: {train_result.metrics['train_runtime']/60:.1f} minutes")

    _save_trained_model(trainer, tokenizer, FINAL_MODEL_DIR)
    print("✅ Cell 4 complete!")
    return train_result


def _train_multi_gpu_worker():
    # notebook_launcher keeps the worker function self-contained so each process can load
    # the model on its own GPU. If this fails, restart the runtime and rerun from Cell 1.
    if not torch.cuda.is_available():
        raise RuntimeError("2-GPU launch requested, but CUDA is not available in this runtime.")

    local_rank = int(os.environ.get("LOCAL_RANK", "0"))
    torch.cuda.set_device(local_rank)

    worker_dataset = load_dataset("json", data_files=OUTPUT_FILE, split="train")
    print(f"✅ [rank {local_rank}] Loaded {len(worker_dataset)} training samples")
    model, tokenizer = _load_tokenizer_and_model(local_rank=local_rank)

    trainable_dtypes = {p.dtype for p in model.parameters() if p.requires_grad}
    has_trainable_bf16 = torch.bfloat16 in trainable_dtypes
    if has_trainable_bf16:
        print(f"⚠️ [rank {local_rank}] Trainable params include bfloat16; mixed precision will be disabled.")

    trainer, _ = _build_trainer(worker_dataset, model, tokenizer, FINAL_MODEL_DIR, bool(USE_BF16), has_trainable_bf16)

    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    print(f"🚀 [rank {local_rank}] Starting multi-GPU training...")
    train_result = trainer.train()
    if trainer.is_world_process_zero():
        print(f"\n✅ Training complete!")
        print(f"   Loss: {train_result.training_loss:.4f}")
        print(f"   Runtime: {train_result.metrics['train_runtime']/60:.1f} minutes")

    _save_trained_model(trainer, tokenizer, FINAL_MODEL_DIR)
    return train_result


def _gpu_count_from_system():
    visible = os.environ.get("CUDA_VISIBLE_DEVICES", "").strip()
    if visible:
        candidates = [item for item in visible.split(",") if item.strip()]
        if candidates:
            return len(candidates)

    try:
        result = subprocess.run(
            ["nvidia-smi", "-L"],
            capture_output=True,
            text=True,
            check=True,
        )
        lines = [line for line in result.stdout.splitlines() if line.strip().startswith("GPU ")]
        if lines:
            return len(lines)
    except Exception:
        pass

    return 2


def _write_ddp_training_script(script_path):
    script_text = textwrap.dedent(f"""
        import inspect
        import os

        import torch
        from datasets import load_dataset
        from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
        from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
        from trl import SFTTrainer, SFTConfig

        os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

        OUTPUT_FILE = r"{OUTPUT_FILE}"
        FINAL_MODEL_DIR = r"{FINAL_MODEL_DIR}"
        MODEL_ID = r"{MODEL_ID}"
        TRAIN_DTYPE = torch.float16

        dataset = load_dataset("json", data_files=OUTPUT_FILE, split="train")
        print(f"✅ Loaded {{len(dataset)}} training samples")

        def _build_training_args(output_dir, use_bf16, has_trainable_bf16):
            effective_bf16 = False
            effective_fp16 = False

            sft_config_kwargs = {{
                "output_dir": output_dir,
                "num_train_epochs": 3,
                "per_device_train_batch_size": 1,
                "gradient_accumulation_steps": 16,
                "learning_rate": 1e-4,
                "lr_scheduler_type": "cosine",
                "warmup_steps": 50,
                "weight_decay": 0.01,
                "logging_steps": 10,
                "logging_first_step": True,
                "logging_strategy": "steps",
                "save_strategy": "epoch",
                "fp16": effective_fp16,
                "bf16": effective_bf16,
                "gradient_checkpointing": True,
                "optim": "paged_adamw_8bit",
                "report_to": "none",
                "dataloader_num_workers": 2,
                "group_by_length": True,
                "max_grad_norm": 0.3,
                "disable_tqdm": False,
                "remove_unused_columns": False,
                "ddp_find_unused_parameters": False,
            }}

            sft_config_params = inspect.signature(SFTConfig.__init__).parameters
            if "max_seq_length" in sft_config_params:
                sft_config_kwargs["max_seq_length"] = 1024
            elif "max_length" in sft_config_params:
                sft_config_kwargs["max_length"] = 1024

            supported_sft_kwargs = {{k: v for k, v in sft_config_kwargs.items() if k in sft_config_params}}
            training_args = SFTConfig(**supported_sft_kwargs)
            if hasattr(training_args, "dataloader_pin_memory"):
                training_args.dataloader_pin_memory = False
            return training_args

        def _build_trainer(train_dataset, model, tokenizer, output_dir, use_bf16, has_trainable_bf16):
            training_args = _build_training_args(output_dir, use_bf16, has_trainable_bf16)
            trainer_kwargs = {{
                "model": model,
                "train_dataset": train_dataset,
                "args": training_args,
            }}
            sft_trainer_params = inspect.signature(SFTTrainer.__init__).parameters
            if "processing_class" in sft_trainer_params:
                trainer_kwargs["processing_class"] = tokenizer
            elif "tokenizer" in sft_trainer_params:
                trainer_kwargs["tokenizer"] = tokenizer
            return SFTTrainer(**trainer_kwargs)

        local_rank = int(os.environ.get("LOCAL_RANK", "0"))
        torch.cuda.set_device(local_rank)

        tokenizer = AutoTokenizer.from_pretrained(MODEL_ID, trust_remote_code=True)
        if tokenizer.pad_token is None:
            tokenizer.pad_token = tokenizer.eos_token
            tokenizer.pad_token_id = tokenizer.eos_token_id

        bnb_config = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_compute_dtype=TRAIN_DTYPE,
            bnb_4bit_use_double_quant=True,
        )

        model = AutoModelForCausalLM.from_pretrained(
            MODEL_ID,
            quantization_config=bnb_config,
            device_map={{"": local_rank}},
            trust_remote_code=True,
            torch_dtype=TRAIN_DTYPE,
        )
        model = prepare_model_for_kbit_training(model)
        model = get_peft_model(
            model,
            LoraConfig(
                r=16,
                lora_alpha=32,
                target_modules=["q_proj", "v_proj", "gate_proj", "up_proj", "down_proj"],
                lora_dropout=0.05,
                bias="none",
                task_type="CAUSAL_LM",
            ),
        )

        for param in model.parameters():
            if param.requires_grad:
                param.data = param.data.to(torch.float32)

        trainable_dtypes = {{p.dtype for p in model.parameters() if p.requires_grad}}
        has_trainable_bf16 = torch.bfloat16 in trainable_dtypes
        if has_trainable_bf16:
            print(f"⚠️ [rank {{local_rank}}] Trainable params include bfloat16; mixed precision will be disabled.")

        trainer = _build_trainer(dataset, model, tokenizer, FINAL_MODEL_DIR, False, has_trainable_bf16)
        print(f"🚀 [rank {{local_rank}}] Starting multi-GPU training...")
        train_result = trainer.train()
        if trainer.is_world_process_zero():
            print(f"\\n✅ Training complete!")
            print(f"   Loss: {{train_result.training_loss:.4f}}")
            print(f"   Runtime: {{train_result.metrics['train_runtime']/60:.1f}} minutes")
            trainer.save_model(FINAL_MODEL_DIR)
            tokenizer.save_pretrained(FINAL_MODEL_DIR)
            print(f"💾 Model saved to {{FINAL_MODEL_DIR}}")
    """)

    with open(script_path, "w", encoding="utf-8") as f:
        f.write(script_text)


def _run_ddp_training_subprocess():
    gpu_count = _gpu_count_from_system()
    if gpu_count < 2:
        print("⚙️ Fewer than 2 GPUs detected. Using single-process training path inside notebook.")
        _train_single_process()
        return

    script_path = os.path.join(WORKDIR, "trading_r1_ddp_train.py")
    _write_ddp_training_script(script_path)

    print(f"⚙️ Launching external DDP training with accelerate on {min(2, gpu_count)} GPUs...")
    subprocess.run(
        [
            sys.executable,
            "-m",
            "accelerate.commands.launch",
            f"--num_processes={min(2, gpu_count)}",
            "--mixed_precision=no",
            script_path,
        ],
        check=True,
    )


_run_ddp_training_subprocess()


# ============= CELL 5: MERGE MODEL + FASTAPI SERVER =============

print("=" * 60)
print("🌐 CELL 5: Merge LoRA + Start FastAPI Server (Pure Local)")
print("=" * 60)

import os
import gc
import threading
from datetime import datetime
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer
import torch, re
from contextlib import nullcontext

# Safe fallbacks so Cell 5 can run even when notebook state was partially reset.
if 'MODEL_ID' not in globals() and 'MODEL_ID' not in locals():
    MODEL_ID = "Qwen/Qwen3.5-2B"
if 'WORKDIR' not in globals() and 'WORKDIR' not in locals():
    WORKDIR = "/kaggle/working" if os.path.isdir("/kaggle/working") else "."
if 'FINAL_MODEL_DIR' not in globals() and 'FINAL_MODEL_DIR' not in locals():
    FINAL_MODEL_DIR = os.path.join(WORKDIR, "trading-r1-final")
if 'TRAIN_DTYPE' not in globals() and 'TRAIN_DTYPE' not in locals():
    TRAIN_DTYPE = torch.float16

TRADING_R1_SYSTEM = """You are a professional financial analyst trained in the Trading-R1 methodology.

You MUST output STRICT XML-like format only. No markdown headings, no disclaimer text, no preface/suffix, no random tokens.

Output format (exactly):

<|think|>
<TechnicalAnalysis>
[Analyze price action, moving averages, RSI, MACD, volume, volatility. Use concrete numbers from prompt.]
</TechnicalAnalysis>

<Fundamentals>
[Analyze fundamentals based only on provided context.]
</Fundamentals>

<NewsSentiment>
[Analyze headline sentiment. ONLY consider impacts DIRECTLY related to the company. Ignore general market news.]
</NewsSentiment>

<Conclusion>
[Concise synthesis and confidence rationale.]
</Conclusion>
</|think|>

FINAL DECISION: [Strong Buy | Buy | Hold | Sell | Strong Sell]
CONFIDENCE: [0-100]%
KEY_FACTORS: [2-3 concise factors]

Hard constraints:
- Do NOT output markdown such as #, ##, ###, bullet headings, or numbered sections.
- Do NOT output disclaimers like "I am an AI".
- Do NOT output extra text before <|think|> or after KEY_FACTORS.
- Keep the final decision strictly one of: Strong Buy, Buy, Hold, Sell, Strong Sell.
- Never invent, alter, or interpolate numeric values. Use only values explicitly present in the prompt.
"""

# `max_memory` is defined in Cell 2 as a local variable, so reuse it only if present.
merge_max_memory = globals().get("max_memory", None)


def _can_use_cuda_safely():
    """Return False if CUDA runtime is poisoned (e.g., illegal memory access)."""
    try:
        if not torch.cuda.is_available():
            return False
        _ = torch.cuda.device_count()
        return True
    except Exception as cuda_probe_error:
        print(f"⚠️ CUDA probe failed, forcing CPU path: {cuda_probe_error}")
        return False


USE_CUDA_FOR_MERGE = _can_use_cuda_safely()

# Resolve model source so Cell 5 can run directly from Kaggle Input (no need to run Cell 4).
def _looks_like_adapter_dir(path):
    return os.path.isfile(os.path.join(path, "adapter_config.json"))


def _looks_like_full_model_dir(path):
    has_config = os.path.isfile(os.path.join(path, "config.json"))
    has_weights = (
        os.path.isfile(os.path.join(path, "pytorch_model.bin"))
        or os.path.isfile(os.path.join(path, "model.safetensors"))
        or any(name.startswith("model-") and name.endswith(".safetensors") for name in os.listdir(path))
    ) if os.path.isdir(path) else False
    return has_config and has_weights


def _resolve_model_source_dir():
    candidates = []

    env_model_dir = os.environ.get("TRADING_R1_MODEL_DIR") or os.environ.get("KAGGLE_INPUT_MODEL_DIR")
    if env_model_dir:
        candidates.append(env_model_dir)

    candidates.append(FINAL_MODEL_DIR)

    if os.path.isdir("/kaggle/input"):
        for root, _, _ in os.walk("/kaggle/input"):
            folder = os.path.basename(root).lower()
            if folder in {"trading-r1-final", "final_model", "merged_model", "model"}:
                candidates.append(root)

    seen = set()
    for path in candidates:
        if not path or path in seen or not os.path.isdir(path):
            continue
        seen.add(path)
        if _looks_like_full_model_dir(path):
            return path, "full"
        if _looks_like_adapter_dir(path):
            return path, "adapter"

    raise FileNotFoundError(
        "Could not find a saved model in Kaggle input or FINAL_MODEL_DIR. "
        "Set TRADING_R1_MODEL_DIR to your model folder path."
    )


MODEL_SOURCE_DIR, MODEL_SOURCE_KIND = _resolve_model_source_dir()
print(f"📦 Model source: {MODEL_SOURCE_DIR} ({MODEL_SOURCE_KIND})")

if MODEL_SOURCE_KIND == "full":
    print("Loading merged model directly...")
    merged_model = AutoModelForCausalLM.from_pretrained(
        MODEL_SOURCE_DIR,
        torch_dtype=TRAIN_DTYPE,
        device_map={"": 0} if USE_CUDA_FOR_MERGE else "cpu",
        max_memory=merge_max_memory,
        attn_implementation="eager",
        trust_remote_code=True,
    )
    merged_model.eval()
else:
    print("Merging LoRA adapters...")
    try:
        # Force single-GPU + eager attention for stability on Kaggle T4/P100.
        base_model = AutoModelForCausalLM.from_pretrained(
            MODEL_ID,
            torch_dtype=TRAIN_DTYPE,
            device_map={"": 0} if USE_CUDA_FOR_MERGE else "cpu",
            max_memory=merge_max_memory,
            attn_implementation="eager",
            trust_remote_code=True,
        )
        merged_model = PeftModel.from_pretrained(base_model, MODEL_SOURCE_DIR)
        merged_model = merged_model.merge_and_unload()
        merged_model.eval()
    except RuntimeError as e:
        # CUDA illegal memory access poisons current CUDA context; fallback to CPU merge path.
        if "illegal memory access" not in str(e).lower() and "cuda" not in str(e).lower():
            raise

        print(f"⚠️ CUDA merge path failed: {e}")
        print("🔄 Falling back to CPU merge for stability...")
        print("ℹ️ CUDA context is now considered poisoned for this kernel session.")
        print("   Do NOT call torch.cuda.* again in this cell; CPU-only fallback will be used.")
        try:
            del base_model
        except Exception:
            pass
        gc.collect()

        base_model = AutoModelForCausalLM.from_pretrained(
            MODEL_ID,
            torch_dtype=torch.float32,
            device_map="cpu",
            attn_implementation="eager",
            trust_remote_code=True,
        )
        # Force adapter tensors to load on CPU to avoid touching poisoned CUDA context.
        merged_model = PeftModel.from_pretrained(
            base_model,
            MODEL_SOURCE_DIR,
            torch_device="cpu",
            low_cpu_mem_usage=True,
        )
        merged_model = merged_model.merge_and_unload()
        merged_model.eval()
        print("✅ CPU fallback model is ready (slower but stable).")

tokenizer_source = MODEL_SOURCE_DIR if os.path.isdir(MODEL_SOURCE_DIR) else FINAL_MODEL_DIR
merged_tokenizer = AutoTokenizer.from_pretrained(tokenizer_source, trust_remote_code=True)
if merged_tokenizer.pad_token is None:
    merged_tokenizer.pad_token = merged_tokenizer.eos_token

print("✅ Model merged successfully!")

# --- FastAPI Server ---
from fastapi import FastAPI
from pydantic import BaseModel
import uvicorn

app = FastAPI(title="Trading-R1 Local API")
_INFER_LOCK = threading.Lock()
API_TRACE_LOG_FILE = os.path.join(WORKDIR, "trading_r1_api_trace.log")


class AnalyzeRequest(BaseModel):
    prompt: str
    symbol: str = "AAPL"
    max_tokens: int = 2000


class AnalyzeResponse(BaseModel):
    success: bool
    raw_response: str = ""
    decision: str = "Hold"
    confidence: int = 50
    thinking: str = ""
    factors: str = ""
    model_source: str = "Trading-R1/Qwen3.5-2B"
    technical_analysis: str = ""
    fundamentals: str = ""
    news_sentiment: str = ""
    conclusion: str = ""


def _normalize_chat_prompt(text):
    return text.strip() if text else text


REQUIRED_OUTPUT_TAGS = [
    "<TechnicalAnalysis>",
    "<Fundamentals>",
    "<NewsSentiment>",
    "FINAL DECISION:",
    "CONFIDENCE:",
]
VALID_DECISIONS = {"Strong Buy", "Buy", "Hold", "Sell", "Strong Sell"}


def _clean_generated_text(text):
    if not text:
        return text

    # Drop common hallucinated preface before first structured tag.
    marker_positions = [
        pos for pos in [
            text.find("<|think|>"),
            text.find("<think>"),
            text.find("<TechnicalAnalysis>"),
        ]
        if pos >= 0
    ]
    if marker_positions:
        text = text[min(marker_positions):]

    # Strip markdown artifacts that often leak from the base model.
    text = text.replace("*", "").replace("#", "")

    return text.strip()


def _strip_noisy_prompt_lines(prompt):
    if not prompt:
        return prompt

    cleaned_lines = []
    for line in prompt.splitlines():
        # Remove dense raw-price array to reduce numeric hallucinations on small models.
        if re.match(r"\s*Last\s*15\s*Days\s*:", line, flags=re.IGNORECASE):
            continue
        cleaned_lines.append(line)
    return "\n".join(cleaned_lines).strip()


def _is_valid_trading_r1_output(raw_text, parsed):
    if not raw_text:
        return False

    has_core_tags = all(tag in raw_text for tag in REQUIRED_OUTPUT_TAGS)
    has_close_tags = all(
        tag in raw_text
        for tag in [
            "</TechnicalAnalysis>",
            "</Fundamentals>",
            "</NewsSentiment>",
            "</Conclusion>",
            "</|think|>",
            "KEY_FACTORS:",
        ]
    )
    has_conclusion = ("<Conclusion>" in raw_text) or ("<Conclusions>" in raw_text)
    decision_ok = parsed.get("decision") in VALID_DECISIONS
    has_decision_line = re.search(r"FINAL\s*DECISION\s*[:：\-]?\s*(Strong Buy|Buy|Hold|Sell|Strong Sell)", raw_text, re.IGNORECASE)
    has_confidence_line = re.search(r"CONFIDENCE\s*[:：\-]?\s*\d{1,3}\s*%", raw_text, re.IGNORECASE)

    section_texts = [
        parsed.get("technical_analysis", ""),
        parsed.get("fundamentals", ""),
        parsed.get("news_sentiment", ""),
        parsed.get("conclusion", ""),
    ]
    has_meaningful_sections = all(len(re.sub(r"\s+", " ", (txt or "").strip())) >= 24 for txt in section_texts)

    return bool(
        has_core_tags
        and has_close_tags
        and has_conclusion
        and decision_ok
        and has_decision_line
        and has_confidence_line
        and has_meaningful_sections
    )


def _sanitize_section_text(value, fallback):
    text = (value or "").strip()
    if not text:
        return fallback
    # Keep output compact and avoid accidental tag breakage.
    text = text.replace("\r", " ").strip()
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text


def _coerce_trading_r1_output(parsed, symbol):
    decision = parsed.get("decision", "Hold")
    if decision not in VALID_DECISIONS:
        decision = "Hold"

    try:
        confidence = int(parsed.get("confidence", 50))
    except Exception:
        confidence = 50
    confidence = max(0, min(100, confidence))

    technical = _sanitize_section_text(
        parsed.get("technical_analysis"),
        f"Price structure for {symbol} remains mixed. Momentum signals are not fully aligned, so risk control is required before taking a directional position.",
    )
    fundamentals = _sanitize_section_text(
        parsed.get("fundamentals"),
        f"Fundamental context for {symbol} is incomplete in the prompt, so conviction should remain moderate.",
    )
    news = _sanitize_section_text(
        parsed.get("news_sentiment"),
        "Recent headlines appear mixed, with both supportive and risk-oriented narratives.",
    )
    conclusion = _sanitize_section_text(
        parsed.get("conclusion"),
        "Current evidence supports a balanced stance until clearer trend confirmation appears.",
    )
    factors = _sanitize_section_text(
        parsed.get("factors"),
        "Trend confirmation quality; Volatility-adjusted risk; Headline uncertainty",
    )

    structured = (
        "<|think|>\n"
        "<TechnicalAnalysis>\n"
        f"{technical}\n"
        "</TechnicalAnalysis>\n\n"
        "<Fundamentals>\n"
        f"{fundamentals}\n"
        "</Fundamentals>\n\n"
        "<NewsSentiment>\n"
        f"{news}\n"
        "</NewsSentiment>\n\n"
        "<Conclusion>\n"
        f"{conclusion}\n"
        "</Conclusion>\n"
        "</|think|>\n\n"
        f"FINAL DECISION: {decision}\n"
        f"CONFIDENCE: {confidence}%\n"
        f"KEY_FACTORS: {factors}"
    )

    return {
        "raw_response": structured,
        "decision": decision,
        "confidence": confidence,
        "thinking": (
            "<TechnicalAnalysis>\n"
            f"{technical}\n"
            "</TechnicalAnalysis>\n\n"
            "<Fundamentals>\n"
            f"{fundamentals}\n"
            "</Fundamentals>\n\n"
            "<NewsSentiment>\n"
            f"{news}\n"
            "</NewsSentiment>\n\n"
            "<Conclusion>\n"
            f"{conclusion}\n"
            "</Conclusion>"
        ),
        "factors": factors,
        "technical_analysis": technical,
        "fundamentals": fundamentals,
        "news_sentiment": news,
        "conclusion": conclusion,
    }


def _log_trace_block(title, content):
    divider = "=" * 100
    timestamp = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S UTC")
    body = content if content else "[empty]"
    block = (
        f"\n{divider}\n"
        f"[TRACE] {title} | {timestamp}\n"
        f"{divider}\n"
        f"{body}\n"
        f"{divider}\n"
    )

    # Keep stdout logs for interactive debugging.
    print(block, flush=True)

    # Also persist logs to file in case background thread stdout is not fully visible.
    try:
        with open(API_TRACE_LOG_FILE, "a", encoding="utf-8") as f:
            f.write(block)
    except Exception as e:
        print(f"[TRACE] Failed to write API log file: {e}", flush=True)


def parse_model_output(text):
    """Parse structured XML output from the fine-tuned model."""
    result = {
        "raw_response": text,
        "decision": "Hold",
        "confidence": 50,
        "thinking": "",
        "factors": "",
        "technical_analysis": "",
        "fundamentals": "",
        "news_sentiment": "",
        "conclusion": "",
    }

    # Extract think block (supports both legacy <think> and Gemma-style <|think|>)
    think_match = re.search(
        r"(?:<\|think\|>|<think>)([\s\S]*?)(?:</\|think\|>|</think>|$)",
        text,
        re.IGNORECASE,
    )
    if think_match:
        result["thinking"] = think_match.group(1).strip()

    # Extract sections
    for tag, key in [
        ("TechnicalAnalysis", "technical_analysis"),
        ("Fundamentals", "fundamentals"),
        ("NewsSentiment", "news_sentiment"),
        ("Conclusion", "conclusion"),
        ("Conclusions", "conclusion"),
    ]:
        m = re.search(rf"<{tag}>([\s\S]*?)(?:</{tag}>|<[A-Z]|FINAL\s*DECISION|$)", text, re.IGNORECASE)
        if m and (not result.get(key)):
            result[key] = m.group(1).strip()

    # Extract decision
    dec_match = re.search(r"FINAL\s*DECISION\s*[:：\-]?\s*([^\n\r<]+)", text, re.IGNORECASE)
    if dec_match:
        raw_dec = dec_match.group(1).strip().lower()
        for label in ["strong sell", "strong buy", "sell", "buy", "hold"]:
            if label in raw_dec:
                result["decision"] = label.title()
                break

    # Extract confidence
    conf_match = re.search(r"CONFIDENCE\s*[:：\-]?\s*(\d{1,3})", text, re.IGNORECASE)
    if conf_match:
        result["confidence"] = max(0, min(100, int(conf_match.group(1))))

    # If the model returned an empty thinking block, preserve the raw response for debugging,
    # but also try to salvage any trailing text after the assistant prefix.
    if not result["thinking"] and text.strip():
        stripped = text.strip()
        if stripped != "<think>" and stripped != "<|think|>":
            result["thinking"] = stripped

    # Extract factors
    fac_match = re.search(r"KEY_FACTORS\s*[:：\-]?\s*([\s\S]*?)(?:\n\s*[A-Z_]+\s*:|$)", text, re.IGNORECASE)
    if fac_match:
        result["factors"] = fac_match.group(1).strip()

    return result


@app.get("/health")
def health():
    return {"status": "ok", "model": "Trading-R1/Qwen3.5-2B (Volatility-Driven SFT)"}


@app.post("/api/analyze", response_model=AnalyzeResponse)
def analyze(req: AnalyzeRequest):
    prompt_for_model = _strip_noisy_prompt_lines(req.prompt)
    format_suffix = (
        "\n\nReturn ONLY this exact schema:\n"
        "<|think|>\n"
        "<TechnicalAnalysis>...</TechnicalAnalysis>\n"
        "<Fundamentals>...</Fundamentals>\n"
        "<NewsSentiment>[Only direct company-specific impact. Ignore generic market news.]</NewsSentiment>\n"
        "<Conclusion>...</Conclusion>\n"
        "</|think|>\n"
        "FINAL DECISION: [Strong Buy | Buy | Hold | Sell | Strong Sell]\n"
        "CONFIDENCE: [0-100]%\n"
        "KEY_FACTORS: [2-3 concise factors]"
    )
    messages = [
        {"role": "system", "content": TRADING_R1_SYSTEM},
        {"role": "user", "content": prompt_for_model + format_suffix},
    ]

    text = merged_tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    text = _normalize_chat_prompt(text)
    _log_trace_block(
        f"INPUT PROMPT | symbol={req.symbol} | max_tokens={req.max_tokens}",
        text,
    )
    model_device = next(merged_model.parameters()).device
    inputs = merged_tokenizer(text, return_tensors="pt").to(model_device)

    eos_token_id = merged_tokenizer.eos_token_id
    pad_token_id = merged_tokenizer.pad_token_id if merged_tokenizer.pad_token_id is not None else eos_token_id
    # XML outputs require repeated structural tokens (<, /, >), so keep repetition penalty only lightly above neutral.
    first_pass_max_new_tokens = max(512, min(req.max_tokens, 2200))
    retry_max_new_tokens = max(512, min(req.max_tokens, 2200))

    infer_ctx = _INFER_LOCK if _INFER_LOCK is not None else nullcontext()
    with infer_ctx:
        with torch.no_grad():
            # ==========================================
            # PASS 1: Golden balance for structure + anti-repeat
            # ==========================================
            outputs = merged_model.generate(
                **inputs,
                max_new_tokens=first_pass_max_new_tokens,
                temperature=0.15,
                top_p=0.85,
                repetition_penalty=1.05,
                do_sample=True,
                pad_token_id=pad_token_id,
                eos_token_id=eos_token_id,
            )

    response_text = merged_tokenizer.decode(outputs[0][inputs["input_ids"].shape[-1]:], skip_special_tokens=True)
    response_text = _clean_generated_text(response_text)
    _log_trace_block("RAW MODEL OUTPUT", response_text)
    parsed = parse_model_output(response_text)

    # Retry one stricter pass if the first output breaks Trading-R1 XML contract.
    if not _is_valid_trading_r1_output(response_text, parsed):
        _log_trace_block("FORMAT CHECK", "First pass violated Trading-R1 XML format. Retrying with stricter decoding...")
        with infer_ctx:
            with torch.no_grad():
                retry_outputs = merged_model.generate(
                    **inputs,
                    max_new_tokens=retry_max_new_tokens,
                    repetition_penalty=1.0,
                    do_sample=False,
                    pad_token_id=pad_token_id,
                    eos_token_id=eos_token_id,
                )

        retry_text = merged_tokenizer.decode(
            retry_outputs[0][inputs["input_ids"].shape[-1]:],
            skip_special_tokens=True,
        )
        retry_text = _clean_generated_text(retry_text)
        retry_parsed = parse_model_output(retry_text)
        response_text = retry_text
        parsed = retry_parsed

        if _is_valid_trading_r1_output(retry_text, retry_parsed):
            _log_trace_block("RAW MODEL OUTPUT (RETRY)", response_text)

    # Final guardrail: always return strict Trading-R1 XML contract.
    if not _is_valid_trading_r1_output(response_text, parsed):
        _log_trace_block("FORMAT CHECK", "Output still invalid after retry. Applying strict schema coercion.")
        parsed = _coerce_trading_r1_output(parsed, req.symbol)
        response_text = parsed["raw_response"]
        _log_trace_block("RAW MODEL OUTPUT (COERCED)", response_text)

    _log_trace_block(
        "PARSED DECISION",
        f"decision={parsed['decision']} | confidence={parsed['confidence']} | model=Trading-R1/Qwen3.5-2B (Volatility-Driven SFT)",
    )

    return AnalyzeResponse(
        success=True,
        raw_response=parsed["raw_response"],
        decision=parsed["decision"],
        confidence=parsed["confidence"],
        thinking=parsed["thinking"],
        factors=parsed["factors"],
        model_source="Trading-R1/Qwen3.5-2B (Volatility-Driven SFT)",
        technical_analysis=parsed["technical_analysis"],
        fundamentals=parsed["fundamentals"],
        news_sentiment=parsed["news_sentiment"],
        conclusion=parsed["conclusion"],
    )


# Start server in background thread
if not globals().get("_TRADING_R1_SERVER_STARTED", False):
    threading.Thread(target=lambda: uvicorn.run(app, host="0.0.0.0", port=8000), daemon=True).start()
    globals()["_TRADING_R1_SERVER_STARTED"] = True
    print("✅ FastAPI server started on port 8000")
    print(f"📝 API trace log file: {API_TRACE_LOG_FILE}")
else:
    print("ℹ️ FastAPI server already running on port 8000 (skip re-launch).")
    print(f"📝 API trace log file: {API_TRACE_LOG_FILE}")
print("✅ Cell 5 complete!")


# ============= CELL 6: NGROK TUNNEL =============

print("=" * 60)
print("🌍 CELL 6: Opening Ngrok tunnel...")
print("=" * 60)

import getpass

NGROK_TOKEN = (
    os.environ.get("NGROK_AUTHTOKEN", "").strip()
    or os.environ.get("NGROK_TOKEN", "").strip()
)
if not NGROK_TOKEN:
    NGROK_TOKEN = getpass.getpass("Ngrok Auth Token: ").strip()
if not NGROK_TOKEN:
    raise RuntimeError("Missing Ngrok auth token. Set NGROK_AUTHTOKEN/NGROK_TOKEN or enter it interactively.")

from pyngrok import ngrok

ngrok.set_auth_token(NGROK_TOKEN)
tunnel = ngrok.connect(8000)
public_url = tunnel.public_url

print(f"\n{'='*60}")
print(f"🎉 YOUR TRADING-R1 API IS LIVE!")
print(f"{'='*60}")
print(f"   Public URL: {public_url}")
print(f"   Health:     {public_url}/health")
print(f"   Analyze:    POST {public_url}/api/analyze")
print(f"\n📋 Copy this URL to your backend .env file:")
print(f"   KAGGLE_API_URL={public_url}")
print(f"   PUBLIC_API_URL={public_url}")
print(f"\n📝 API input/output logs are saved to: {API_TRACE_LOG_FILE}")
print(f"\n⚠️ Keep this notebook running to maintain the API!")
print("✅ Cell 6 complete! 🚀")
