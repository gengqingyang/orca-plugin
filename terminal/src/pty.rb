# Static helper embedded in worker.mjs. Never interpolate input or workspace
# names into this program. The inherited cwd is set by Node's spawn.
require 'pty'
require 'io/console'

STDIN.binmode
STDOUT.binmode
STDOUT.sync = true
# Let zsh source its normal login and interactive startup files exactly once.
# No shell command or workspace path is injected into the terminal.
master, writer, shell = PTY.spawn('/bin/zsh', '-li')
master.binmode
writer.binmode
writer.sync = true
master.winsize = [24, 80]

# Do not block PTY output or stdin EOF detection behind a stopped reader.
frames = ''.b
pending = ''.b
begin
  loop do
    readable, writable = IO.select([STDIN, master], pending.empty? ? [] : [writer])
    if readable.include?(STDIN)
      frames << STDIN.readpartial(65536)
      while (offset = frames.index("\n"))
        frame = frames.slice!(0, offset + 1).chomp
        case frame.getbyte(0)
        when 73 # I + base64, including raw control keys
          pending << frame[1..-1].unpack1('m0')
          raise IOError if pending.bytesize > 1048576
        when 83 # S + rows + space + columns
          master.winsize = frame[1..-1].split.map(&:to_i)
        end
      end
    end
    if writable.include?(writer)
      count = writer.write_nonblock(pending, exception: false)
      pending.slice!(0, count) if count.is_a?(Integer)
    end
    STDOUT.write(master.readpartial(32768)) if readable.include?(master)
  end
rescue IOError, Errno::EIO, Errno::EPIPE, Interrupt
ensure
  master.close
  writer.close
  begin
    25.times do
      break if Process.waitpid(shell, Process::WNOHANG)
      sleep 0.02
    end
    unless $?
      Process.kill('KILL', shell)
      Process.waitpid(shell)
    end
  rescue Errno::ESRCH, Errno::ECHILD
  end
end
exit($? && $?.exitstatus || 1)
