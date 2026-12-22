import type { SourceKind, StreamProtocol, StructSchema } from "../types/telemetry";

export type SnippetLang = "python" | "stm32" | "arduino";

export function buildPythonSnippet(
  sourceKind: SourceKind,
  endpoint: string,
  protocol: StreamProtocol
): string {
  const [host = "127.0.0.1", portStr = "9000"] = endpoint.split(":");
  const port = Number(portStr) || 9000;
  const isTcpServer = sourceKind === "tcp_server";
  const isTcpClient = sourceKind === "tcp_client";

  const frameExpr =
    protocol === "fire_water"
      ? `f"{math.sin(t):.4f},{math.cos(t):.4f}\\n".encode()`
      : protocol === "regex_kv"
      ? `f"ref={math.sin(t):.4f} act={math.cos(t):.4f}\\n".encode()`
      : `struct.pack("<2f", math.sin(t), math.cos(t)) + b"\\x00\\x00\\x80\\x7f"`;

  if (isTcpServer) {
    return `import math, socket, struct, time
sock = socket.create_connection(("${host}", ${port}))
t = 0.0
while True:
    sock.sendall(${frameExpr})
    t += 0.01
    time.sleep(0.001)`;
  }
  if (isTcpClient) {
    return `import math, socket, struct, time
srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.bind(("${host}", ${port}))
srv.listen(1)
conn, _ = srv.accept()
t = 0.0
while True:
    conn.sendall(${frameExpr})
    t += 0.01
    time.sleep(0.001)`;
  }
  return `import math, socket, struct, time
sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
t = 0.0
while True:
    sock.sendto(${frameExpr}, ("${host}", ${port}))
    t += 0.01
    time.sleep(0.001)`;
}

export function buildStm32Snippet(
  protocol: StreamProtocol,
  structSchema: StructSchema
): string {
  if (protocol === "fire_water") {
    return `/* STM32 HAL UART - FireWater CSV */
#include <stdio.h>
#include <string.h>

void seria_send_firewater(UART_HandleTypeDef *huart, float ch0, float ch1) {
    char buf[96];
    int len = snprintf(buf, sizeof(buf), "%.4f,%.4f\\n", ch0, ch1);
    if (len > 0) {
        HAL_UART_Transmit(huart, (uint8_t *)buf, (uint16_t)len, 10);
    }
}`;
  }
  if (protocol === "custom_struct") {
    const hdr = structSchema.headerHex.trim() || "AA 55";
    const hdrBytes = hdr
      .split(/\s+/)
      .filter(Boolean)
      .map((b) => `0x${b.toUpperCase()}`)
      .join(", ");
    const fieldsComment = structSchema.fields
      .map((f) => `// ${f.name}: ${f.dataType}_${f.endian} * ${f.scale}`)
      .join("\n    ");
    return `/* STM32 HAL UART - Custom Struct (${structSchema.checksum}) */
void seria_send_struct(UART_HandleTypeDef *huart, const uint8_t *payload, uint16_t n) {
    static const uint8_t HDR[] = { ${hdrBytes} };
    ${fieldsComment}
    HAL_UART_Transmit(huart, (uint8_t *)HDR, sizeof(HDR), 10);
    HAL_UART_Transmit(huart, (uint8_t *)payload, n, 10);
    // Append ${structSchema.checksum} checksum bytes if enabled
}`;
  }
  if (protocol === "regex_kv") {
    return `/* STM32 HAL UART - Key=Value Log */
#include <stdio.h>

void seria_send_kv(UART_HandleTypeDef *huart, float ref, float act) {
    char buf[96];
    int len = snprintf(buf, sizeof(buf), "ref=%.3f act=%.3f\\n", ref, act);
    if (len > 0) {
        HAL_UART_Transmit(huart, (uint8_t *)buf, (uint16_t)len, 10);
    }
}`;
  }
  return `/* STM32 HAL UART - VOFA+ JustFloat (Little-Endian f32 + tail) */
#include <string.h>

void seria_send_justfloat(UART_HandleTypeDef *huart, const float *ch, uint8_t count) {
    uint8_t buf[64 * 4 + 4];
    if (count > 64) count = 64;
    memcpy(buf, ch, count * sizeof(float));
    buf[count * 4 + 0] = 0x00;
    buf[count * 4 + 1] = 0x00;
    buf[count * 4 + 2] = 0x80;
    buf[count * 4 + 3] = 0x7F;
    HAL_UART_Transmit(huart, buf, (uint16_t)(count * 4 + 4), 10);
}`;
}

export function buildArduinoSnippet(protocol: StreamProtocol): string {
  if (protocol === "fire_water") {
    return `// Arduino / ESP32 - FireWater CSV
void sendFireWater(float ch0, float ch1) {
  Serial.print(ch0, 4);
  Serial.print(',');
  Serial.println(ch1, 4);
}`;
  }
  if (protocol === "regex_kv") {
    return `// Arduino / ESP32 - Key=Value Log
void sendKV(float ref, float act) {
  Serial.print("ref=");
  Serial.print(ref, 3);
  Serial.print(" act=");
  Serial.println(act, 3);
}`;
  }
  return `// Arduino / ESP32 - VOFA+ JustFloat
void sendJustFloat(const float *ch, size_t count) {
  static const uint8_t tail[4] = {0x00, 0x00, 0x80, 0x7F};
  Serial.write(reinterpret_cast<const uint8_t *>(ch), count * sizeof(float));
  Serial.write(tail, 4);
}`;
}

export function buildSnippetByLang(
  lang: SnippetLang,
  sourceKind: SourceKind,
  endpoint: string,
  protocol: StreamProtocol,
  structSchema: StructSchema
): string {
  if (lang === "stm32") return buildStm32Snippet(protocol, structSchema);
  if (lang === "arduino") return buildArduinoSnippet(protocol);
  return buildPythonSnippet(sourceKind, endpoint, protocol);
}
