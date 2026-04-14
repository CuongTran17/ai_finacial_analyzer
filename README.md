# AI Financial Analyzer

AI Financial Analyzer la he thong phan tich tai chinh dung backend Node.js/Express, MySQL, frontend HTML/CSS/JavaScript va AI runtime Trading-R1 chay tu Kaggle/Colab qua API tu xa.

## Tong quan

- Backend: Node.js + Express
- Database: MySQL
- Frontend: HTML/CSS/JavaScript + Lightweight Charts
- AI Runtime: Trading-R1 API qua `COLAB_API_URL` hoac `KAGGLE_API_URL`

## Luong chinh

1. Ingestion lay OHLCV va news
2. Calculator tinh SMA7, EMA21, RSI14, MACD
3. AI Engine goi Trading-R1 API de sinh phan tich
4. Luu ket qua vao CSDL
5. Frontend hien thi nhan dinh, do tin cay va backtest

## Cai dat nhanh

```bash
npm install
copy .env.example .env
npm run setup-db
npm run dev
```

Mo trinh duyet tai http://localhost:5000

## Cau hinh .env

- `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_PORT`
- `FINNHUB_API_KEY`
- `COLAB_API_URL` hoac `KAGGLE_API_URL`

## Link Kaggle backend

Notebook backend Kaggle: [https://www.kaggle.com/code/cuongtran17/ai-finetune-ipynb](https://www.kaggle.com/code/cuongtran17/ai-finetune-ipynb)

Notebook nay duoc dung de chay Step 1 + Step 2, tao `train_data_mini.jsonl` va dang tai API Trading-R1.

## Scripts chinh

- `npm run dev`: chay backend voi nodemon
- `npm run setup-db`: tao schema CSDL
- `npm run seed-db`: seed du lieu mau
- `npm run seed-historical`: lay OHLCV lich su va tinh lai indicators
- `npm run export-training-data`: xuat CSV huan luyen tu MySQL
- `npm run backtest`: chay backtest tu file CSV mac dinh

## Ghi chu

- Repository nay uu tien runtime Trading-R1 local/remote, khong con giu tai lieu runtime OpenAI/Gemini cu.
- Cac file du lieu backtest va training duoc giu lai neu con duoc script tham chieu.
