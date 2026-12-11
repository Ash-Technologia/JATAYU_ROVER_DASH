#pragma once
#include <Arduino.h>

// Lightweight, timer-free FlySky iBUS receiver parser (115200 8N1).
// Replaces IBusBM to avoid legacy ESP32 2.x hardware-timer APIs on Arduino-ESP32 3.x.
// Frame format: 0x20 0x40 + 14 x uint16_t LE channels + uint16_t LE checksum (0xFFFF - sum).
class IBusRx {
public:
  static constexpr uint8_t MAX_CHANNELS = 14;
  uint32_t cnt_rec = 0;

  void begin(HardwareSerial& serial) {
    stream_ = &serial;
    state_ = DISCARD;
    ptr_ = 0;
    len_ = 0;
    chksum_ = 0;
    lchksum_ = 0;
    lastByteMs_ = millis();
  }

  void loop() {
    if (!stream_) return;
    while (stream_->available() > 0) {
      uint32_t now = millis();
      if (now - lastByteMs_ >= 3) {
        state_ = GET_LENGTH;
      }
      lastByteMs_ = now;

      uint8_t v = (uint8_t)stream_->read();
      switch (state_) {
        case GET_LENGTH:
          if (v <= 0x20 && v > 3) {
            ptr_ = 0;
            len_ = v - 3;
            chksum_ = 0xFFFF - v;
            state_ = GET_DATA;
          } else {
            state_ = DISCARD;
          }
          break;
        case GET_DATA:
          buf_[ptr_++] = v;
          chksum_ -= v;
          if (ptr_ == len_) state_ = GET_CHKSUML;
          break;
        case GET_CHKSUML:
          lchksum_ = v;
          state_ = GET_CHKSUMH;
          break;
        case GET_CHKSUMH:
          if (chksum_ == (uint16_t)((v << 8) | lchksum_)) {
            if (len_ >= 29 && buf_[0] == 0x40) {
              for (uint8_t i = 0; i < MAX_CHANNELS; i++) {
                uint8_t idx = 1 + i * 2;
                ch_[i] = (uint16_t)(buf_[idx] | (buf_[idx + 1] << 8));
              }
              cnt_rec++;
            }
          }
          state_ = DISCARD;
          break;
        case DISCARD:
        default:
          break;
      }
    }
  }

  uint16_t readChannel(uint8_t ch) const {
    return (ch < MAX_CHANNELS) ? ch_[ch] : 0;
  }

private:
  enum State : uint8_t { GET_LENGTH, GET_DATA, GET_CHKSUML, GET_CHKSUMH, DISCARD };
  HardwareSerial* stream_ = nullptr;
  State state_ = DISCARD;
  uint8_t buf_[32] = {0};
  uint8_t ptr_ = 0;
  uint8_t len_ = 0;
  uint16_t chksum_ = 0;
  uint8_t lchksum_ = 0;
  uint32_t lastByteMs_ = 0;
  uint16_t ch_[MAX_CHANNELS] = {0};
};
