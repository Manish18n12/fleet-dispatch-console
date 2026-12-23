FROM python:3.11-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY sim ./sim
COPY scenarios ./scenarios
COPY data ./data
ENV PYTHONUNBUFFERED=1
ENTRYPOINT ["python", "-m", "sim"]
