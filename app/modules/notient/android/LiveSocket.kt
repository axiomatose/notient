/// Component: a WebSocket that only listens, for live updates (Android has none of its own)
/// Documentation: documentation/frontend/exact3-data.md
package exact.local.notient

import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.DataInputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

internal class LiveSocket(server: String, path: String) : Closeable {
    private val socket: Socket
    private val input: DataInputStream
    private val random = SecureRandom()

    init {
        val uri = URI(server)
        val secure = uri.scheme == "https"
        val port = if (uri.port >= 0) uri.port else if (secure) 443 else 80
        // The same rule as every other request: no plain connection unless the app allows it.
        check(secure || android.security.NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted(uri.host))
        val plain = Socket()
        try {
            plain.connect(InetSocketAddress(uri.host.trim('[', ']'), port), 15_000)
            plain.soTimeout = 15_000
            socket = if (!secure) plain else (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(plain, uri.host, port, true).also {
                it as SSLSocket
                // A bare socket checks the certificate but not whose it is.
                it.sslParameters = it.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
                it.startHandshake()
            }
            val key = Base64.encodeToString(ByteArray(16).also(random::nextBytes), Base64.NO_WRAP)
            val host = uri.host + if (uri.port >= 0) ":${uri.port}" else ""
            socket.getOutputStream().run {
                write("GET $path HTTP/1.1\r\nHost: $host\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: $key\r\nSec-WebSocket-Version: 13\r\n\r\n".toByteArray())
                flush()
            }
            input = DataInputStream(socket.getInputStream().buffered())
            val head = generateSequence { line().ifEmpty { null } }.toList()
            val proof = Base64.encodeToString(MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()), Base64.NO_WRAP)
            check(head.firstOrNull()?.split(" ")?.getOrNull(1) == "101")
            check(head.any { it.substringBefore(":").equals("Sec-WebSocket-Accept", true) && it.substringAfter(":").trim() == proof })
            socket.soTimeout = 30_000
        } catch (error: Exception) {
            plain.close()
            throw error
        }
    }

    private fun line(): String {
        val text = StringBuilder()
        while (true) {
            val c = input.readUnsignedByte().toChar()
            if (c == '\n') return text.toString().trimEnd('\r')
            check(text.length < 8192)
            text.append(c)
        }
    }

    private fun tell(kind: Int, body: ByteArray = ByteArray(0)) {
        val mask = ByteArray(4).also(random::nextBytes)
        val frame = byteArrayOf((0x80 or kind).toByte(), (0x80 or body.size).toByte()) + mask + ByteArray(body.size) { (body[it].toInt() xor mask[it % 4].toInt()).toByte() }
        socket.getOutputStream().run { write(frame); flush() }
    }

    /** The next text, or null when the server hung up. */
    fun next(): String? {
        val text = ByteArrayOutputStream()
        while (true) {
            var quiet = 0
            // Quiet for 30 seconds: ask whether the server is still there, and give up when a second wait brings nothing.
            val first = run {
                while (true) {
                    try {
                        return@run input.readUnsignedByte()
                    } catch (error: SocketTimeoutException) {
                        if (++quiet > 1) throw error
                        tell(9)
                    }
                }
                @Suppress("UNREACHABLE_CODE") 0
            }
            var size = (input.readUnsignedByte() and 0x7f).toLong()
            if (size == 126L) size = input.readUnsignedShort().toLong() else if (size == 127L) size = input.readLong()
            check(size in 0..(4 shl 20))
            val body = ByteArray(size.toInt()).also(input::readFully)
            when (first and 0x0f) {
                0, 1 -> {
                    text.write(body)
                    check(text.size() <= 4 shl 20)
                    if (first and 0x80 != 0) return text.toString("UTF-8")
                }
                8 -> return null
                9 -> tell(10, body)
            }
        }
    }

    override fun close() {
        runCatching { socket.close() }
    }
}
