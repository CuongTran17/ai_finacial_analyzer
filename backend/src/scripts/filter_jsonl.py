import json
import random
import os

INPUT_FILE = "train_data.jsonl"
OUTPUT_FILE = "train_data_mini.jsonl"
TARGET_SAMPLES = 1000

REQUIRED_TAGS = [
    "<TechnicalAnalysis>",
    "<Fundamentals>",
    "<NewsSentiment>",
    "<Conclusion>",
    "</think>",
    "FINAL DECISION:"
]

def validate_and_filter_data():
    print(f"🚀 Bắt đầu đọc và lọc dữ liệu từ {INPUT_FILE}...")
    
    if not os.path.exists(INPUT_FILE):
        print(f"❌ Lỗi: Không tìm thấy file {INPUT_FILE}")
        return
        
    valid_samples = []
    invalid_count = 0
    
    with open(INPUT_FILE, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
                
            try:
                data = json.loads(line)
                
                # Assume standard format where the last message is assistant
                messages = data.get("messages", [])
                if len(messages) < 3:
                    invalid_count += 1
                    continue
                    
                assistant_msg = messages[-1].get("content", "")
                
                # Check for required structural tags
                is_valid = True
                for tag in REQUIRED_TAGS:
                    if tag not in assistant_msg:
                        is_valid = False
                        break
                        
                if is_valid:
                    valid_samples.append(data)
                else:
                    invalid_count += 1
                    
            except json.JSONDecodeError:
                invalid_count += 1
                
    print(f"📊 Đã đánh giá: {len(valid_samples) + invalid_count} mẫu.")
    print(f"✅ Số mẫu hợp lệ (đủ cấu trúc XML & thẻ): {len(valid_samples)}")
    print(f"⚠️ Số mẫu bị loại bỏ (thiếu tag hoặc lỗi định dạng): {invalid_count}")
    
    # Shuffle and select 1000 samples
    if len(valid_samples) > TARGET_SAMPLES:
        print(f"🔀 Đang trộn ngẫu nhiên và chọn {TARGET_SAMPLES} mẫu tốt nhất...")
        selected_samples = random.sample(valid_samples, TARGET_SAMPLES)
    else:
        print(f"ℹ️ Số lượng mẫu hợp lệ ({len(valid_samples)}) nhỏ hơn mục tiêu ({TARGET_SAMPLES}). Lấy toàn bộ.")
        selected_samples = valid_samples
        
    # Write to mini jsonl
    with open(OUTPUT_FILE, "w", encoding="utf-8") as out:
        for sample in selected_samples:
            out.write(json.dumps(sample, ensure_ascii=False) + "\n")
            
    print(f"🎉 Hoàn tất! Đã xuất {len(selected_samples)} mẫu ra file: {OUTPUT_FILE}")

if __name__ == "__main__":
    validate_and_filter_data()
