#include <Arduino.h>
#include <Servo.h>
#include <avr/interrupt.h>
#include <util/atomic.h>
#include <stdio.h>
#include <string.h>

namespace {

constexpr uint8_t kStartPin = 2;
constexpr uint8_t kWheelPin = 3;
constexpr uint8_t kMotorPwmPin = 5;
constexpr uint8_t kMotorIn1Pin = 7;
constexpr uint8_t kMotorIn2Pin = 8;
constexpr uint8_t kSteeringPin = 9;
constexpr uint8_t kRearTriggerPin = 10;
constexpr uint8_t kRearEchoPin = 11;  // PB3 / PCINT3 on ATmega328P
constexpr uint8_t kStopLoopPin = 12;

constexpr uint16_t kDeadmanMs = 200;
constexpr uint16_t kStartDebounceMs = 30;
constexpr uint16_t kNeutralSpanMs = 60;
constexpr uint8_t kNeutralFramesRequired = 3;
constexpr uint16_t kDirectionChangeMs = 50;
constexpr uint16_t kTelemetryIntervalMs = 50;
constexpr uint16_t kRearPeriodMs = 65;
constexpr uint16_t kRearEchoTimeoutMs = 28;
constexpr uint16_t kRearFreshnessMs = 160;
constexpr uint16_t kRearClearanceMm = 90;

// Calibrate on the actual steering linkage and motor driver before powered tests.
constexpr uint16_t kSteerLeftUs = 1200;
constexpr uint16_t kSteerCenterUs = 1500;
constexpr uint16_t kSteerRightUs = 1800;
constexpr uint8_t kMinForwardPwm = 30;
constexpr uint8_t kMinReversePwm = 27;
constexpr uint8_t kMaxForwardPwm = 180;
constexpr uint8_t kMaxReversePwm = 105;
static_assert(kMinForwardPwm < kMaxForwardPwm && kMinReversePwm < kMaxReversePwm,
              "Minimum PWM must be below its calibrated limit");

// Numbers are part of the host/MCU wire protocol.
enum State : uint8_t { Waiting = 0, Armed = 1, Latched = 2 };
enum StopReason : uint8_t { None = 0, HostEmergency = 1, Timeout = 2, Interlock = 3 };
enum EchoState : uint8_t { EchoIdle, EchoRising, EchoFalling, EchoComplete };

Servo steeringServo;
State state = Waiting;
StopReason stopReason = None;
int16_t commandSpeed = 0;
int16_t commandSteering = 0;
int8_t motorDirection = 0;
int8_t previousDrivenDirection = 0;
uint8_t motorPwm = 0;
uint16_t steeringPulse = kSteerCenterUs;
uint32_t motorOffSinceMs = 0;
bool reverseHeld = false;

bool rawStartPressed = false;
bool stableStartPressed = false;
bool releasedWhileReady = false;
uint32_t rawStartSinceMs = 0;

bool haveCommand = false;
uint16_t lastDriveSequence = 0;
uint32_t lastCommandMs = 0;
uint32_t firstNeutralMs = 0;
uint8_t neutralFrames = 0;
uint16_t telemetrySequence = 0;
uint32_t lastTelemetryMs = 0;
char input[48];
uint8_t inputSize = 0;
bool dropInputLine = false;

volatile uint32_t wheelTicks = 0;
volatile EchoState echoState = EchoIdle;
volatile uint32_t echoRiseUs = 0;
volatile uint32_t echoLengthUs = 0;
uint32_t lastRearTriggerMs = 0;
uint32_t lastRearReadingMs = 0;
uint16_t rearMm = 0;

void wheelTick() {
  ++wheelTicks;
}

void setSteering(int16_t value) {
  const int32_t span = value < 0 ? kSteerCenterUs - kSteerLeftUs : kSteerRightUs - kSteerCenterUs;
  const uint16_t target = kSteerCenterUs + static_cast<int32_t>(value) * span / 1000;
  if (target == steeringPulse) return;
  steeringPulse = target;
  steeringServo.writeMicroseconds(steeringPulse);
}

void turnMotorOff(uint32_t now) {
  if (!motorDirection) return;
  analogWrite(kMotorPwmPin, 0);
  digitalWrite(kMotorIn1Pin, LOW);
  digitalWrite(kMotorIn2Pin, LOW);
  motorOffSinceMs = now;
  motorDirection = 0;
  motorPwm = 0;
}

void latchStop(StopReason reason, uint32_t now) {
  if (state == Latched) return;
  turnMotorOff(now);
  setSteering(0);
  commandSpeed = commandSteering = 0;
  state = Latched;
  stopReason = reason;
}

void checkInterlocks(uint32_t now) {
  if (digitalRead(kStopLoopPin) == HIGH) {
    latchStop(Interlock, now);
  } else if (state == Armed && now - lastCommandMs >= kDeadmanMs) {
    latchStop(Timeout, now);
  }
}

uint16_t crc16(const char* data, uint8_t length) {
  uint16_t crc = 0xFFFF;
  for (uint8_t index = 0; index < length; ++index) {
    crc ^= static_cast<uint16_t>(static_cast<uint8_t>(data[index])) << 8;
    for (uint8_t bit = 0; bit < 8; ++bit) {
      const bool high = (crc & 0x8000) != 0;
      crc <<= 1;
      if (high) crc ^= 0x1021;
    }
  }
  return crc;
}

bool parseCrc(const char* cursor, uint16_t& value) {
  value = 0;
  for (uint8_t index = 0; index < 4; ++index) {
    const char character = *cursor++;
    uint8_t digit;
    if (character >= '0' && character <= '9') {
      digit = character - '0';
    } else if (character >= 'A' && character <= 'F') {
      digit = character - 'A' + 10;
    } else {
      return false;
    }
    value = (value << 4) | digit;
  }
  return *cursor == '\0';
}

bool parseUnsigned(const char*& cursor, uint16_t limit, char delimiter, uint16_t& value) {
  value = 0;
  if (*cursor < '0' || *cursor > '9') return false;
  do {
    const uint8_t digit = *cursor++ - '0';
    if (value > (limit - digit) / 10) return false;
    value = value * 10 + digit;
  } while (*cursor >= '0' && *cursor <= '9');
  if (*cursor != delimiter) return false;
  if (delimiter) ++cursor;
  return true;
}

bool parseControl(const char*& cursor, char delimiter, int16_t& value) {
  const bool negative = *cursor == '-';
  if (negative) ++cursor;
  uint16_t magnitude;
  if (!parseUnsigned(cursor, 1000, delimiter, magnitude)) return false;
  value = negative ? -static_cast<int16_t>(magnitude) : static_cast<int16_t>(magnitude);
  return true;
}

void acceptDrive(uint16_t sequence, int16_t speed, int16_t steering, uint32_t now) {
  if (state == Latched) return;
  const uint16_t advance = sequence - lastDriveSequence;
  if (haveCommand && (advance == 0 || advance > 32767)) return;

  if (!haveCommand || now - lastCommandMs >= kDeadmanMs || speed || steering) {
    neutralFrames = 0;
    releasedWhileReady = false;
  }
  if (!speed && !steering) {
    if (!neutralFrames) firstNeutralMs = now;
    if (neutralFrames < kNeutralFramesRequired) ++neutralFrames;
  }
  if (speed >= 0) reverseHeld = false;
  haveCommand = true;
  lastDriveSequence = sequence;
  lastCommandMs = now;
  commandSpeed = speed;
  commandSteering = steering;
}

void parseInput(uint32_t now) {
  input[inputSize] = '\0';
  char* separator = strrchr(input, ',');
  uint16_t suppliedCrc;
  if (!separator || !parseCrc(separator + 1, suppliedCrc) ||
      suppliedCrc != crc16(input, separator - input)) return;

  *separator = '\0';
  if (input[1] != ',') return;
  const char* cursor = input + 2;
  uint16_t sequence;
  if (input[0] == 'E' && parseUnsigned(cursor, 65535, '\0', sequence)) {
    // A valid emergency frame always removes power, including a duplicated E frame.
    latchStop(HostEmergency, now);
  } else if (input[0] == 'D') {
    int16_t speed;
    int16_t steering;
    if (parseUnsigned(cursor, 65535, ',', sequence) && parseControl(cursor, ',', speed) &&
        parseControl(cursor, '\0', steering)) {
      acceptDrive(sequence, speed, steering, now);
    }
  }
}

void receiveCommands(uint32_t now) {
  // Bound work per loop even if RX is saturated. Only complete valid frames count.
  for (uint8_t count = 0; count < 64 && Serial.available() > 0; ++count) {
    const int incoming = Serial.read();
    if (incoming == '\n') {
      if (inputSize && !dropInputLine) parseInput(now);
      inputSize = 0;
      dropInputLine = false;
    } else if (incoming < 32 || incoming > 126 || inputSize >= sizeof(input) - 1) {
      dropInputLine = true;
    } else if (!dropInputLine) {
      input[inputSize++] = static_cast<char>(incoming);
    }
  }
}

void updateStartButton(uint32_t now) {
  const bool pressed = digitalRead(kStartPin) == LOW;
  if (pressed != rawStartPressed) {
    rawStartPressed = pressed;
    rawStartSinceMs = now;
  }
  const bool stableForDebounce = now - rawStartSinceMs >= kStartDebounceMs;
  const bool freshPress = stableForDebounce && rawStartPressed && !stableStartPressed;
  if (stableForDebounce) stableStartPressed = rawStartPressed;

  const bool ready = state == Waiting && haveCommand && !commandSpeed && !commandSteering &&
                     neutralFrames >= kNeutralFramesRequired &&
                     lastCommandMs - firstNeutralMs >= kNeutralSpanMs &&
                     now - lastCommandMs < kDeadmanMs;
  if (!ready) {
    releasedWhileReady = false;
    return;
  }
  if (!rawStartPressed && !stableStartPressed && stableForDebounce) releasedWhileReady = true;
  if (freshPress && releasedWhileReady && digitalRead(kStopLoopPin) == LOW) {
    state = Armed;
    releasedWhileReady = false;
  }
}

uint16_t freshRearDistance(uint32_t now) {
  return now - lastRearReadingMs < kRearFreshnessMs ? rearMm : 0;
}

void serviceRearSensor(uint32_t now) {
  uint32_t durationUs = 0;
  bool complete = false;
  bool timedOut = false;
  ATOMIC_BLOCK(ATOMIC_RESTORESTATE) {
    if (echoState == EchoComplete) {
      complete = true;
      durationUs = echoLengthUs;
      echoState = EchoIdle;
    } else if (echoState != EchoIdle && now - lastRearTriggerMs >= kRearEchoTimeoutMs) {
      timedOut = true;
      echoState = EchoIdle;
    }
  }
  if (complete) {
    rearMm = durationUs >= 116 && durationUs <= 23324 ? durationUs * 343UL / 2000 : 0;
    lastRearReadingMs = now;
  } else if (timedOut) {
    rearMm = 0;
  }

  if (now - lastRearTriggerMs < kRearPeriodMs) return;
  lastRearTriggerMs = now;
  if (digitalRead(kRearEchoPin) == HIGH) {
    rearMm = 0;
    return;
  }
  echoState = EchoRising;
  digitalWrite(kRearTriggerPin, HIGH);
  delayMicroseconds(10);
  digitalWrite(kRearTriggerPin, LOW);
}

void applyOutputs(uint32_t now) {
  if (state != Armed) return;
  setSteering(commandSteering);
  const int8_t desiredDirection = (commandSpeed > 0) - (commandSpeed < 0);
  if (desiredDirection < 0 && freshRearDistance(now) < kRearClearanceMm) reverseHeld = true;
  if (!desiredDirection || (desiredDirection < 0 && reverseHeld)) {
    turnMotorOff(now);
    return;
  }

  if (motorDirection && desiredDirection != motorDirection) turnMotorOff(now);
  if (!motorDirection) {
    if (previousDrivenDirection && previousDrivenDirection != desiredDirection &&
        now - motorOffSinceMs < kDirectionChangeMs) return;
    digitalWrite(kMotorIn1Pin, desiredDirection > 0 ? HIGH : LOW);
    digitalWrite(kMotorIn2Pin, desiredDirection < 0 ? HIGH : LOW);
    motorDirection = desiredDirection;
    previousDrivenDirection = desiredDirection;
  }
  const uint16_t magnitude = commandSpeed < 0 ? -commandSpeed : commandSpeed;
  const uint8_t limit = desiredDirection > 0 ? kMaxForwardPwm : kMaxReversePwm;
  const uint8_t minimum = desiredDirection > 0 ? kMinForwardPwm : kMinReversePwm;
  const uint8_t pwm = minimum + static_cast<uint32_t>(magnitude) * (limit - minimum) / 1000;
  if (pwm != motorPwm) {
    analogWrite(kMotorPwmPin, pwm);
    motorPwm = pwm;
  }
}

void sendTelemetry(uint32_t now) {
  if (now - lastTelemetryMs < kTelemetryIntervalMs) return;
  uint32_t ticks;
  ATOMIC_BLOCK(ATOMIC_RESTORESTATE) { ticks = wheelTicks; }
  char frame[64];
  const int payloadSize = snprintf(frame, sizeof(frame), "T,%u,%lu,%lu,%u,%u,%u,%u",
      static_cast<unsigned int>(telemetrySequence), static_cast<unsigned long>(now),
      static_cast<unsigned long>(ticks), static_cast<unsigned int>(state),
      static_cast<unsigned int>(stopReason), static_cast<unsigned int>(lastDriveSequence),
      static_cast<unsigned int>(freshRearDistance(now)));
  if (payloadSize < 0 || payloadSize + 6 >= static_cast<int>(sizeof(frame))) return;
  const int frameSize = payloadSize + 6;  // comma, four hex characters, LF
  if (Serial.availableForWrite() < frameSize) return;
  snprintf(frame + payloadSize, sizeof(frame) - payloadSize, ",%04X\n",
           static_cast<unsigned int>(crc16(frame, payloadSize)));
  Serial.write(reinterpret_cast<const uint8_t*>(frame), frameSize);
  ++telemetrySequence;
  lastTelemetryMs = now;
}

}  // namespace

ISR(PCINT0_vect) {
  const bool high = (PINB & _BV(PB3)) != 0;
  if (echoState == EchoRising && high) {
    echoRiseUs = micros();
    echoState = EchoFalling;
  } else if (echoState == EchoFalling && !high) {
    echoLengthUs = micros() - echoRiseUs;
    echoState = EchoComplete;
  }
}

void setupDriveController() {
  digitalWrite(kMotorPwmPin, LOW);
  digitalWrite(kMotorIn1Pin, LOW);
  digitalWrite(kMotorIn2Pin, LOW);
  digitalWrite(kRearTriggerPin, LOW);
  pinMode(kMotorPwmPin, OUTPUT);
  pinMode(kMotorIn1Pin, OUTPUT);
  pinMode(kMotorIn2Pin, OUTPUT);
  pinMode(kRearTriggerPin, OUTPUT);
  pinMode(kRearEchoPin, INPUT);
  pinMode(kStopLoopPin, INPUT_PULLUP);
  pinMode(kStartPin, INPUT_PULLUP);
  pinMode(kWheelPin, INPUT_PULLUP);
  pinMode(kSteeringPin, OUTPUT);

  const uint32_t now = millis();
  rawStartPressed = stableStartPressed = digitalRead(kStartPin) == LOW;
  rawStartSinceMs = now;
  steeringServo.writeMicroseconds(kSteerCenterUs);
  steeringServo.attach(kSteeringPin);
  checkInterlocks(now);
  attachInterrupt(digitalPinToInterrupt(kWheelPin), wheelTick, FALLING);
  PCMSK0 |= _BV(PCINT3);
  PCIFR = _BV(PCIF0);
  PCICR |= _BV(PCIE0);
  lastRearTriggerMs = now - kRearPeriodMs;
  lastTelemetryMs = now - kTelemetryIntervalMs;
  Serial.begin(115200, SERIAL_8N1);
}

void updateDriveController() {
  uint32_t now = millis();
  checkInterlocks(now);
  receiveCommands(now);
  now = millis();
  checkInterlocks(now);
  serviceRearSensor(now);
  updateStartButton(now);
  applyOutputs(now);
  sendTelemetry(now);
}
