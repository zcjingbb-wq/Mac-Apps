# WRO Autopilot

WRO 2026「未来工程师·无人驾驶」的车载参考实现。面向高中队伍的开发和训练。包含可装到参考车上的 Linux 主控程序、ATmega328P 下位机、标定模板、闭环模拟和测试。

## 参考硬件

| 部件 | 本版接口 |
| --- | --- |
| 计算主控 | Raspberry Pi 或兼容的 64 位 Linux 单板机，Python ≥ 3.11，USB 摄像头 |
| 电机板 | Arduino Uno R3 或经典 ATmega328P Nano，车内 USB 串口 115200 8N1 |
| 底盘 | 四轮单转向执行器，带霍尔脉冲的牵引轮，PWM/EN + IN1/IN2 的 H 桥 |
| 车身输入 | 实体启动按钮、常闭停止回路、后向 HC-SR04 |
| 标称几何 | 轴距 160 mm，车身 200 × 125 mm，后悬 42 mm，最大前轮转向约 28.6° |

后向测距参考安装在车尾面前方 60 mm、朝正后且视线无遮挡的位置。模板的 100 mm 停止阈值是从传感器测量，需和车身实际剩余距离、回波角度及制动距离一起验证。[下位机接线、波特率及状态码](firmware/README.md)

## 车载流程

1. 上电后摄像头开始取帧。主控确认有新鲜的赛道观测及正常遥测，持续向电机板发送中立帧。电机板确认常闭回路及实体按钮的先释放后按下，才允许输出动力。
2. 相机地平面标定把赛道和标志转换成米。控制器按赛道曲率调整转向和速度，从相反颜色的一对拐角线索及车轮里程估计圈数。
3. 障碍挑战根据红绿标志选择规定的通行侧，提前横移并在车尾通过前保持方向。数据丢失、近场无安全通路、下位机停止或轮速异常时停止。
4. 开放挑战行驶三圈后减速停在结束直道。障碍挑战观测两块品红色停车边界，在停车区旁停稳，再按车身扫掠范围、最小转弯半径和后向测距限制搜索多段轨迹。规划在独立线程运行。执行时使用轮速里程，转向就位后才移动。未找到安全轨迹或实测后向距离不足时停止。
5. 到端点或触发故障时输出零牵引并结束本轮。心跳、CRC、帧序号、实体回路及倒车限制由下位机独立执行，超时锁止后须实体复位。

赛时计算和日志在车内完成，运行不调用大模型，无外部网络接口。主控与电机板之间的串口属于车内控制连接。车载无线模块是否禁用须在设备本身核验。

## 运行模拟

在项目目录执行。模拟只需 Python 标准库。

```bash
python3 -m wro_autopilot.sim --challenge open --trials 10
python3 -m wro_autopilot.sim --challenge obstacle --seed 2032 --direction both
python3 -m wro_autopilot.sim --challenge obstacle --trials 14 --json
```

模拟使用自行车运动模型，分别检查真实圈数、车身接触、标志通行侧和最终是否完整入位。模拟回放的感知量来自几何模型，视觉模块另用合成透视图测试。随机场景有可能失败，批量命令以退出状态 1 明确报告失败。可用 `--trace` 检查失败所在阶段。

0.1.0 模拟验收结果如下。完成判定取自模拟场地的车辆几何，不使用程序自报的终止状态作为唯一依据。

| 组合 | 完成 | 其余结果 |
| --- | ---: | --- |
| 开放挑战，十个种子双向 | 20/20 | 无碰撞 |
| 默认障碍标志位，十四个种子双向 | 21/28 | 五次通道保护停车、两次后向距离保护停车，无碰撞 |
| 中央障碍标志位，十六个种子双向 | 31/32 | 一次后向距离保护停车，无碰撞 |

## 装车与验收

1. 在练习台按[接线文档](firmware/README.md)接好停止回路。安装 Arduino AVR core 和 Servo 库，先编译 `firmware/WRODriveController`。使用目标板类型烧录后，架空车轮检查转向符号、前后档、舵机行程、实体发车、断线停机和倒车禁用。
2. 将两个参考 TOML 复制为本地副本。固定摄像头，按 [视觉配置注释](config/vision-reference.toml)用四个已知地面点做标定。实测轴距、车身尺寸、每个编码器脉冲的距离、车尾探头位置和低速刹停距离；校准电机最低 PWM、转向行程及左右比例。实拍保存一帧后先只读检查感知。
3. 校准并通过架空检查后，设置实际 Linux USB 路径，并将本地的 `runtime.calibration_confirmed` 设为 `true`。运行主控并等待串口报告就位，再用实体按钮发车。
4. 先做低速开放挑战，覆盖顺逆两向和四个不同起点。再依次验证红绿标志通行、停车区旁的停车、单段倒车以及完整泊车。用录像与本地日志核对接触情况。队员需要用自己的实车、赛道和赛区规则完成验收。

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -e '.[vehicle,test]'
cp config/vehicle-reference.toml config/local-vehicle.toml
cp config/vision-reference.toml config/local-vision.toml
.venv/bin/python -m wro_autopilot vision-check --vision-config config/local-vision.toml frame.png
.venv/bin/python -m wro_autopilot run --config config/local-vehicle.toml --vision-config config/local-vision.toml
.venv/bin/python -m pytest -q
```

### 上电自启动

练习台手动启动验证通过后，可使用 [systemd 单元](deploy/wro-autopilot.service)。参考路径为 `/opt/wro-autopilot`，运行账户 `wro` 需要读取程序配置并访问摄像头和下位机串口。日志目录若启用，也需要有写权限。按实际路径和账号调整单元，将其安装到 `/etc/systemd/system/wro-autopilot.service` 后执行 `sudo systemctl daemon-reload` 和 `sudo systemctl enable wro-autopilot.service`。再用完整断电重启验证上电等待、实体发车与故障锁止。

## 边界

- 参考配置假设从允许的起始直道中间区域发车。停车位内发车、实际场地墙体变化下的稳定性、临时规则和官方计分仍需单独验收。
- 使用等效的摄像头、主控或底盘时，需要重新标定和验收。仿真不模拟轮胎打滑、电机响应差异、超声探头波束、曝光变化或实际动力制动。
- 正式参赛须按组委会的独立开发规则由队员完成和解释车辆软件。本仓库用于理解实现、做台架和模拟参考。国际规则见 §3.3、§9 和 §11，中国或其他赛区以其发布文件为准。 [WRO 2026 国际规则](https://wro-association.org/wp-content/uploads/WRO-2026-Future-Engineers-Self-Driving-Cars-General-Rules.pdf) · [中国赛区规则](https://www.semia.com/static/upload/file/20260702/1782967954170715.pdf)
