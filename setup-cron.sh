#!/bin/bash

# AI Financial Analyzer - Cron Job Setup Script
# Hướng dẫn cấu hình các tác vụ tự động

echo "🔧 Setting up Cron Jobs..."
echo ""

# Display current crontab
echo "📋 Current Crontab:"
crontab -l

# Instructions for manual setup
cat << 'EOF'

=== CRON JOB SETUP INSTRUCTIONS ===

To add automated jobs, edit your crontab:
  crontab -e

Add these lines:

# Data Ingestion at 4 PM EST daily (16:00)
0 16 * * * cd /path/to/AI-Financial-Analyzer && npm run ingest

# AI Analysis at 5 PM EST daily (17:00)
0 17 * * * cd /path/to/AI-Financial-Analyzer && npm run analyze

# System
If running on Windows, use Task Scheduler instead:
1. Open Task Scheduler
2. Create Basic Task
3. Set trigger to 4 PM (16:00) daily
4. Set action to: C:\nodejs\node.exe C:\path\to\AI-Financial-Analyzer\backend\src\scripts\ingest.js

=== TIMEZONE CONFIGURATION ===

The schedule uses server time. To set to EST:
- Linux/Mac: sudo timedatectl set-timezone America/New_York
- Windows: Settings → Time & Language → Region

Current Timezone:
EOF

if [[ "$OSTYPE" == "linux-gnu"* ]]; then
  timedatectl
elif [[ "$OSTYPE" == "darwin"* ]]; then
  date +%Z
fi

echo ""
echo "✓ Setup instructions displayed. Configure crontab as shown above."
