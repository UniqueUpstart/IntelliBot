# Q1 / T1 真机遥测桥接

该服务只读订阅 Q1 或 T1 的 ROS 2 关节、电池和可选 IMU 数据，并通过 WebSocket
发送给 Aloria 的 `Simulation.html`。它不创建任何控制发布者或服务客户端。

WebSocket 快照使用协议版本 `2`，其中 `robotModel` 为 `q1` 或 `t1`；前端必须选择
与 bridge 相同的型号，否则拒绝连接。

## 前置条件

- Ubuntu 22.04.x
- ROS 2 Humble
- 已编译并加载与机器人匹配的官方 SDK：
  - Q1：v1.1.8.0，22 个活动关节
  - T1：v1.1.10.0，14 个活动关节
- 机器人已在 Primebot APP 中临时开启开发者模式并重新上下电
- 开发电脑和机器人处于同一有线网段

将电脑有线网卡配置为 `10.1.1.99/24`，网关留空，并验证：

```bash
ping 10.1.1.100
ping 10.1.1.101
source /opt/ros/humble/setup.bash
source /path/to/matching-sdk/install/setup.bash
ros2 node list
ros2 topic list
ros2 topic echo /aima/hal/joint/state --once
ros2 topic echo /aima/hal/bms/state --once
```

同时按官方 SDK 文档设置 `ROS_DOMAIN_ID=0`、FastDDS 网卡及 UDP 缓冲区。

## 安装与启动

```bash
python3 -m pip install --user -r bridge/requirements.txt
source /opt/ros/humble/setup.bash
source /path/to/matching-sdk/install/setup.bash
python3 bridge/q1_telemetry_bridge.py \
  --robot q1 \
  --bind 0.0.0.0 \
  --port 8765 \
  --origin http://127.0.0.1:8080 \
  --origin http://localhost:8080
```

T1 使用独立的 SDK 和桥接命令：

```bash
source /opt/ros/humble/setup.bash
source "$HOME/t1-sdk/install/setup.bash"
export ROS_DOMAIN_ID=0

python3 bridge/q1_telemetry_bridge.py \
  --robot t1 \
  --bind 0.0.0.0 \
  --port 8765 \
  --origin http://127.0.0.1:8080 \
  --origin http://localhost:8080
```

首次运行会打印随机只读令牌，完整地址类似：

```text
ws://10.1.1.99:8765/telemetry?token=...
```

将该地址填入 `Simulation.html` 的“连接真机”对话框，并在 Model 下拉框中选择与 bridge
一致的机器人型号。型号不一致时前端会拒绝连接。

如果 Aloria 页面从其他地址打开，需要增加对应的 `--origin`。不要把没有鉴权的
WebSocket 直接暴露到公网。

## IMU 与低层运动控制

IMU 话题只在低层运控模式提供。启用前必须将机器人平放在软垫上、清空周围区域，
并准备急停或远程断网手段，然后使用手机 APP 开启低层运动控制并运行：

```bash
python3 bridge/q1_telemetry_bridge.py \
  --robot q1 \
  --bind 0.0.0.0 \
  --port 8765 \
  --low-level \
  --origin http://127.0.0.1:8080 \
  --origin http://localhost:8080
```

T1 同样支持 `--robot t1 --low-level`。测试完成后先关闭低层运动控制，再让机器人离开受保护状态。

## 本地测试

协议与只读边界测试不依赖 ROS 2：

```bash
python3 -B -m unittest discover -s bridge -p 'test_*.py'
```

浏览器协议测试：

```bash
node frontend/tests/robot_telemetry_protocol_test.mjs
```

## 验证只读边界

```bash
ros2 node info /aloria_q1_telemetry_bridge
ros2 node info /aloria_t1_telemetry_bridge
```

输出中不应出现以下控制接口的发布者或客户端：

- `/aima/hal/joint/command`
- `/aima/mc/locomotion/velocity`
- `/aimdk_5Fmsgs/srv/SetMcAction`
- `/aimdk_5Fmsgs/srv/SetMcMotion`
